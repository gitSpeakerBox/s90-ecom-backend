import type { ClientSession, Types } from 'mongoose'
import { runInTransaction } from '../db/transaction.js'
import { Badge, type BadgeDocument } from '../models/badge.model.js'
import { Product } from '../models/product.model.js'
import type { ImageAsset } from '../types/common.js'
import type { BadgeDoc } from '../types/documents.js'
import type { CreateBadgeRequest } from '../types/dto/requests.js'
import type { BadgeResponse } from '../types/dto/responses.js'
import type { updateBadgeFieldsSchema } from '../validation/catalog.schemas.js'
import type { z } from 'zod'
import { AppError } from '../utils/AppError.js'
import { isDuplicateKeyError } from '../utils/mongoErrors.js'
import { assertValidImages, destroyQuietly, uploadAll, type ImageStorage, type UploadFile } from './imageStorage.js'

/**
 * Badges (Admin › Badges): normal badges and sponsor badges in the one
 * `badges` collection, distinguished by `type`. Products reference badges by ID
 * (Product.badgeIds); the storefront shows a product's active badges.
 * Badge images (required for sponsor badges, shown as the logo) are uploaded to
 * Cloudinary.
 */

export type AdminBadgeResponse = BadgeResponse & { productCount: number }
type UpdateBadgeInput = z.infer<typeof updateBadgeFieldsSchema>

const IMAGE_FOLDER = 'badges'
const PENDING_IMAGE = { url: 'https://pending.invalid/upload' }

const badgeNotFound = () => new AppError(404, 'BADGE_NOT_FOUND', 'Badge not found.')
const nameTaken = () =>
  new AppError(409, 'BADGE_NAME_TAKEN', 'A badge with this name already exists.', [{ path: 'name.en', message: 'is already used by another badge' }])
const sponsorNeedsImage = () =>
  new AppError(400, 'VALIDATION_ERROR', 'The data is invalid.', [{ path: 'image', message: 'a sponsor badge needs a logo image' }])
const publicIdOf = (image: ImageAsset | undefined) => (image?.publicId ? [image.publicId] : [])
const sessionOption = (session: ClientSession | null) => (session ? { session } : {})

type LeanBadge = BadgeDoc & { _id: Types.ObjectId }

function toResponse(doc: LeanBadge, productCount: number): AdminBadgeResponse {
  const { _id, ...rest } = doc
  const json = JSON.parse(JSON.stringify({ id: String(_id), ...rest })) as BadgeResponse
  return { ...json, productCount }
}

/** Number of products carrying each badge. */
async function productCounts(ids?: Types.ObjectId[]): Promise<Map<string, number>> {
  const rows = await Product.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: ids ? { badgeIds: { $in: ids } } : { 'badgeIds.0': { $exists: true } } },
    { $unwind: '$badgeIds' },
    ...(ids ? [{ $match: { badgeIds: { $in: ids } } }] : []),
    { $group: { _id: '$badgeIds', n: { $sum: 1 } } },
  ])
  return new Map(rows.map((r) => [String(r._id), r.n]))
}

async function respond(doc: BadgeDocument): Promise<AdminBadgeResponse> {
  const counts = await productCounts([doc._id])
  return toResponse(doc.toObject() as LeanBadge, counts.get(String(doc._id)) ?? 0)
}

/** Admin: every badge (active and inactive, both types), newest first, with its product count. */
export async function listAdminBadges(): Promise<AdminBadgeResponse[]> {
  const [badges, counts] = await Promise.all([Badge.find().sort({ createdAt: -1, _id: -1 }).lean<LeanBadge[]>(), productCounts()])
  return badges.map((b) => toResponse(b, counts.get(String(b._id)) ?? 0))
}

/** Badge names are unique across both types, ignoring case. */
async function assertNameFree(name: string, exceptId?: Types.ObjectId): Promise<void> {
  const clash = await Badge.findOne({ 'name.en': name, ...(exceptId ? { _id: { $ne: exceptId } } : {}) })
    .collation({ locale: 'en', strength: 2 })
    .select('_id')
    .lean()
  if (clash) throw nameTaken()
}

async function saveOrConflict(badge: BadgeDocument, uploaded: ImageAsset[], storage: ImageStorage): Promise<void> {
  try {
    await badge.save()
  } catch (err) {
    await destroyQuietly(storage, uploaded.flatMap(publicIdOf))
    throw isDuplicateKeyError(err) ? nameTaken() : err
  }
}

async function loadBadge(id: string): Promise<BadgeDocument> {
  const badge = /^[a-f\d]{24}$/i.test(id) ? await Badge.findById(id) : null
  if (!badge) throw badgeNotFound()
  return badge
}

/**
 * Creates a badge. The image (optional for normal badges, required for sponsor
 * badges) is uploaded only after the data was validated, and removed again if
 * the save fails.
 */
export async function createBadge(input: CreateBadgeRequest, file: UploadFile | undefined, storage: ImageStorage): Promise<AdminBadgeResponse> {
  if (input.type === 'sponsor' && !file) throw sponsorNeedsImage()
  if (file) assertValidImages([file])
  await assertNameFree(input.name.en)
  const badge = new Badge({ ...input, ...(file ? { image: PENDING_IMAGE } : {}) })
  await badge.validate()

  const uploaded = file ? await uploadAll(storage, [file], IMAGE_FOLDER) : []
  if (uploaded[0]) badge.set('image', uploaded[0])
  await saveOrConflict(badge, uploaded, storage)
  return respond(badge)
}

/**
 * Updates a badge's names, type, price, style or Active status, and replaces or
 * removes its image. The old image is deleted from Cloudinary only after the
 * database change succeeded. Products keep the badge (they reference its ID).
 */
export async function updateBadge(
  id: string,
  input: UpdateBadgeInput,
  file: UploadFile | undefined,
  storage: ImageStorage
): Promise<AdminBadgeResponse> {
  if (file) assertValidImages([file])
  const badge = await loadBadge(id)
  const { removeImage, ...fields } = input
  if (fields.name) await assertNameFree(fields.name.en, badge._id)
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) badge.set(key, value)

  const oldImage = badge.toObject().image
  const dropImage = Boolean(removeImage) && !file
  if (dropImage) badge.set('image', undefined)
  if (file) badge.set('image', PENDING_IMAGE)
  if (badge.type === 'sponsor' && !badge.image?.url) throw sponsorNeedsImage()
  await badge.validate()

  const uploaded = file ? await uploadAll(storage, [file], IMAGE_FOLDER) : []
  if (uploaded[0]) badge.set('image', uploaded[0])
  await saveOrConflict(badge, uploaded, storage)
  if (uploaded[0] || dropImage) await destroyQuietly(storage, publicIdOf(oldImage))
  return respond(badge)
}

/**
 * Deletes a badge and removes it from every product that carries it (other
 * badges on those products are kept). Orders keep their own badge snapshot.
 * The image is deleted from Cloudinary after the database change succeeded.
 */
export async function deleteBadge(id: string, storage: ImageStorage): Promise<{ removedFromProducts: number }> {
  const badge = await loadBadge(id)
  const removedFromProducts = await runInTransaction(async (session) => {
    const pulled = await Product.updateMany({ badgeIds: badge._id }, { $pull: { badgeIds: badge._id } }, sessionOption(session))
    const deleted = await Badge.deleteOne({ _id: badge._id }, sessionOption(session))
    if (deleted.deletedCount !== 1) throw badgeNotFound()
    return pulled.modifiedCount
  })
  await destroyQuietly(storage, publicIdOf(badge.toObject().image))
  return { removedFromProducts }
}
