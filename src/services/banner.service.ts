import { Types } from 'mongoose'
import { Banner, type BannerDocument } from '../models/banner.model.js'
import { Category } from '../models/category.model.js'
import type { ImageAsset } from '../types/common.js'
import type { BannerDoc, CategoryDoc } from '../types/documents.js'
import type { BannerListQuery, CreateBannerRequest, UpdateBannerRequest } from '../types/dto/requests.js'
import type { BannerResponse, CategorySummary } from '../types/dto/responses.js'
import { AppError } from '../utils/AppError.js'
import { assertValidImages, destroyQuietly, uploadAll, type ImageStorage, type UploadFile } from './imageStorage.js'

/**
 * Hero banners and sub banners (Admin › Hero Banners / Sub Banners).
 *
 * `placement` decides where a banner is shown:
 *   hero: home-jerseys | home-shoes (Home page sliders) | jerseys-page | shoes-page
 *   sub:  home-jerseys-strip | home-shoes-strip (Home page rows) | jerseys-page-cards | shoes-page-cards
 * The storefront receives active banners only, in display order (then oldest
 * first). Images are uploaded to Cloudinary.
 */

const IMAGE_FOLDER = 'banners'

export type BannerWithCategory = BannerResponse & { category: (CategorySummary & { isActive: boolean }) | null }

const bannerNotFound = () => new AppError(404, 'BANNER_NOT_FOUND', 'Banner not found.')
const publicIdOf = (image: ImageAsset | undefined) => (image?.publicId ? [image.publicId] : [])

type LeanBanner = BannerDoc & { _id: Types.ObjectId }
type LeanCategory = CategoryDoc & { _id: Types.ObjectId }

function toResponse(b: LeanBanner, categories: Map<string, LeanCategory>): BannerWithCategory {
  const { _id, ...rest } = b
  const c = b.categoryId ? categories.get(String(b.categoryId)) : undefined
  const json = JSON.parse(JSON.stringify({ id: String(_id), ...rest })) as BannerResponse
  return {
    ...json,
    category: c ? { id: String(c._id), slug: c.slug, name: JSON.parse(JSON.stringify(c.name)), type: c.type, isActive: c.isActive } : null,
  }
}

async function categoriesOf(banners: LeanBanner[]): Promise<Map<string, LeanCategory>> {
  const ids = [...new Set(banners.map((b) => b.categoryId).filter(Boolean).map(String))]
  if (!ids.length) return new Map()
  const found = await Category.find({ _id: { $in: ids } }).select('slug name type isActive').lean<LeanCategory[]>()
  return new Map(found.map((c) => [String(c._id), c]))
}

// Display order first; banners with the same order are shown oldest first (new banners join the end).
const ORDER = { placement: 1, displayOrder: 1, createdAt: 1, _id: 1 } as const

/**
 * Storefront: active banners only, optionally of one placement / kind. A
 * banner linked to an inactive (or deleted) category is hidden with it.
 */
export async function listStorefrontBanners(query: BannerListQuery): Promise<BannerWithCategory[]> {
  const filter = { isActive: true, ...(query.placement ? { placement: query.placement } : {}), ...(query.kind ? { kind: query.kind } : {}) }
  const banners = await Banner.find(filter).sort(ORDER).lean<LeanBanner[]>()
  const categories = await categoriesOf(banners)
  return banners
    .map((b) => toResponse(b, categories))
    .filter((b) => !b.categoryId || b.category?.isActive === true)
}

/** Admin: every banner (active and blocked). */
export async function listAdminBanners(query: BannerListQuery): Promise<BannerWithCategory[]> {
  const filter = { ...(query.placement ? { placement: query.placement } : {}), ...(query.kind ? { kind: query.kind } : {}) }
  const banners = await Banner.find(filter).sort(ORDER).lean<LeanBanner[]>()
  const categories = await categoriesOf(banners)
  return banners.map((b) => toResponse(b, categories))
}

async function loadBanner(id: string): Promise<BannerDocument> {
  const banner = /^[a-f\d]{24}$/i.test(id) ? await Banner.findById(id) : null
  if (!banner) throw bannerNotFound()
  return banner
}

async function respond(doc: BannerDocument): Promise<BannerWithCategory> {
  const lean = doc.toObject() as LeanBanner
  return toResponse(lean, await categoriesOf([lean]))
}

async function assertCategory(categoryId: string | null | undefined): Promise<void> {
  if (!categoryId) return
  if (!(await Category.exists({ _id: categoryId }))) {
    throw new AppError(400, 'INVALID_REFERENCE', 'The selected category does not exist.', [{ path: 'categoryId', message: 'category does not exist' }])
  }
}

/** Creates a banner; the image file is required and is uploaded only after the data was validated. */
export async function createBanner(input: CreateBannerRequest, file: UploadFile | undefined, storage: ImageStorage): Promise<BannerWithCategory> {
  if (!file) throw new AppError(400, 'VALIDATION_ERROR', 'The data is invalid.', [{ path: 'image', message: 'add a banner image' }])
  assertValidImages([file])
  await assertCategory(input.categoryId)
  const banner = new Banner({ ...input, categoryId: input.categoryId ?? null, image: { url: 'https://pending.invalid/upload' } })
  await banner.validate()

  const [image] = await uploadAll(storage, [file], IMAGE_FOLDER)
  banner.set('image', image)
  try {
    await banner.save()
  } catch (err) {
    await destroyQuietly(storage, publicIdOf(image))
    throw err
  }
  return respond(banner)
}

/**
 * Updates a banner (type / location, category, text, order, Active). A new
 * image is uploaded first; the old one is deleted from Cloudinary only after
 * the database change succeeded.
 */
export async function updateBanner(id: string, input: Partial<UpdateBannerRequest>, file: UploadFile | undefined, storage: ImageStorage): Promise<BannerWithCategory> {
  if (file) assertValidImages([file])
  const banner = await loadBanner(id)
  if (input.categoryId !== undefined) await assertCategory(input.categoryId)
  for (const [key, value] of Object.entries(input)) if (value !== undefined) banner.set(key, value)
  await banner.validate()

  const oldImage = banner.toObject().image
  const uploaded = file ? await uploadAll(storage, [file], IMAGE_FOLDER) : []
  if (uploaded[0]) banner.set('image', uploaded[0])
  try {
    await banner.save()
  } catch (err) {
    await destroyQuietly(storage, uploaded.flatMap(publicIdOf))
    throw err
  }
  if (uploaded[0]) await destroyQuietly(storage, publicIdOf(oldImage))
  return respond(banner)
}

/** Deletes a banner and then its Cloudinary image. */
export async function deleteBanner(id: string, storage: ImageStorage): Promise<void> {
  const banner = await loadBanner(id)
  await Banner.deleteOne({ _id: banner._id })
  await destroyQuietly(storage, publicIdOf(banner.toObject().image))
}
