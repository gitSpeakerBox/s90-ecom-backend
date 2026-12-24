import { Types } from 'mongoose'
import { Reel, type ReelDocument } from '../models/reel.model.js'
import type { ReelDoc, ReelMediaDoc } from '../types/documents.js'
import type { CreateReelRequest, ReelListQuery, UpdateReelRequest } from '../validation/reel.schemas.js'
import { AppError } from '../utils/AppError.js'
import { sizedImageUrl } from '../utils/imageUrl.js'
import { assertValidImages, assertValidVideo, destroyQuietly, detectImageFormat, detectVideoFormat, uploadAll, type ImageStorage, type UploadFile } from './imageStorage.js'
import { logger } from '../utils/logger.js'

/**
 * Admin › Reels Management: images and videos shown in the media row of
 * product pages, by product category.
 *
 * Each item stores only its category (a product type, the same values as
 * Product.type) and the uploaded file. A product page asks for the active
 * media of its own product's type, so an item uploaded under Jerseys appears
 * on every jersey page; no product is linked or changed. The file is uploaded
 * to Cloudinary (images like banner images, videos as Cloudinary videos); its
 * type is detected from the file itself.
 */

const MEDIA_FOLDER = 'reels'

export interface ReelResponse {
  id: string
  /** Product type the item is shown for (null only on an item saved without one). */
  category: ReelDoc['category'] | null
  media: ReelMediaDoc
  isActive: boolean
  createdAt?: Date
  updatedAt?: Date
}

type LeanReel = ReelDoc & { _id: Types.ObjectId }

const reelNotFound = () => new AppError(404, 'REEL_NOT_FOUND', 'Media item not found.')
const invalid = (path: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'The data is invalid.', [{ path, message }])

// Newest first (a new upload appears first in its category).
const NEWEST = { createdAt: -1, _id: -1 } as const

function toResponse(r: LeanReel): ReelResponse {
  return {
    id: String(r._id),
    category: r.category ?? null,
    media: JSON.parse(JSON.stringify(r.media)) as ReelMediaDoc,
    isActive: r.isActive,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }
}

/** Storefront delivery size of an image (the stored original is unchanged); videos as uploaded. */
function deliveredMedia(media: ReelMediaDoc): ReelMediaDoc {
  return media.type === 'image' ? { ...media, url: sizedImageUrl(media.url, 'detail') } : media
}

/** Storefront: the active media of one product category, newest first, up to `limit` (one row by default). */
export async function listStorefrontReels(query: ReelListQuery): Promise<ReelResponse[]> {
  const reels = await Reel.find({ category: query.category, isActive: true }).sort(NEWEST).limit(query.limit).lean<LeanReel[]>()
  return reels.map((r) => {
    const res = toResponse(r)
    return { ...res, media: deliveredMedia(res.media) }
  })
}

/** Admin: every media item (active and inactive), newest first. */
export async function listAdminReels(): Promise<ReelResponse[]> {
  const reels = await Reel.find().sort(NEWEST).lean<LeanReel[]>()
  return reels.map(toResponse)
}

async function loadReel(id: string): Promise<ReelDocument> {
  const reel = /^[a-f\d]{24}$/i.test(id) ? await Reel.findById(id) : null
  if (!reel) throw reelNotFound()
  return reel
}

const respond = (doc: ReelDocument): ReelResponse => toResponse(doc.toObject() as LeanReel)

/** Checks the file (type from its bytes, size per type) before anything is uploaded. */
function mediaTypeOf(file: UploadFile): ReelMediaDoc['type'] {
  if (detectImageFormat(file.buffer)) {
    assertValidImages([file])
    return 'image'
  }
  if (detectVideoFormat(file.buffer)) {
    assertValidVideo(file)
    return 'video'
  }
  throw new AppError(400, 'INVALID_MEDIA', 'The file is not an acceptable image or video.', [
    { file: file.originalname, message: 'use a JPEG, PNG, WebP or AVIF image, or an MP4, WebM or MOV video' },
  ])
}

async function uploadMedia(file: UploadFile, type: ReelMediaDoc['type'], storage: ImageStorage): Promise<ReelMediaDoc> {
  if (type === 'image') {
    const [image] = await uploadAll(storage, [file], MEDIA_FOLDER)
    if (!image) throw new AppError(502, 'IMAGE_UPLOAD_FAILED', 'The image could not be uploaded. Please try again.')
    return { type, url: image.url, ...(image.publicId ? { publicId: image.publicId } : {}), ...(image.width ? { width: image.width } : {}), ...(image.height ? { height: image.height } : {}) }
  }
  try {
    const video = await storage.uploadVideo(file, MEDIA_FOLDER)
    return {
      type,
      url: video.url,
      publicId: video.publicId,
      ...(video.width ? { width: video.width } : {}),
      ...(video.height ? { height: video.height } : {}),
      ...(video.duration !== undefined ? { duration: video.duration } : {}),
      posterUrl: video.posterUrl,
    }
  } catch (err) {
    if (err instanceof AppError) throw err
    logger.error('Video upload failed', err instanceof Error ? err.message : err)
    throw new AppError(502, 'VIDEO_UPLOAD_FAILED', 'The video could not be uploaded. Please try again.')
  }
}

/** Deletes a media file from Cloudinary (as an image or a video) once nothing references it. */
async function destroyMedia(storage: ImageStorage, media: ReelMediaDoc | undefined): Promise<void> {
  if (!media?.publicId) return
  if (media.type === 'image') {
    await destroyQuietly(storage, [media.publicId])
    return
  }
  await storage.destroy(media.publicId, 'video').catch(() => {
    logger.warn(`Could not delete a video from Cloudinary; delete manually: ${media.publicId}`)
  })
}

/** Creates a media item (one file); the file is uploaded only after the data was validated. */
export async function createReel(input: CreateReelRequest, file: UploadFile | undefined, storage: ImageStorage): Promise<ReelResponse> {
  if (!file) throw invalid('media', 'add an image or a video')
  const type = mediaTypeOf(file)
  const reel = new Reel({ ...input, media: { type, url: 'https://pending.invalid/upload' } })
  await reel.validate()

  const media = await uploadMedia(file, type, storage)
  reel.set('media', media)
  try {
    await reel.save()
  } catch (err) {
    await destroyMedia(storage, media)
    throw err
  }
  return respond(reel)
}

/**
 * Updates a media item (category, Active, or a new file). A new file is
 * uploaded first; the old one is deleted from Cloudinary only after the
 * database change succeeded.
 */
export async function updateReel(id: string, input: Partial<UpdateReelRequest>, file: UploadFile | undefined, storage: ImageStorage): Promise<ReelResponse> {
  const type = file ? mediaTypeOf(file) : null
  const reel = await loadReel(id)
  for (const [key, value] of Object.entries(input)) if (value !== undefined) reel.set(key, value)
  await reel.validate()

  const oldMedia = reel.toObject().media
  const media = file && type ? await uploadMedia(file, type, storage) : null
  if (media) reel.set('media', media)
  try {
    await reel.save()
  } catch (err) {
    if (media) await destroyMedia(storage, media)
    throw err
  }
  if (media) await destroyMedia(storage, oldMedia)
  return respond(reel)
}

/** Deletes a media item and then its Cloudinary file (no product is touched). */
export async function deleteReel(id: string, storage: ImageStorage): Promise<void> {
  const reel = await loadReel(id)
  await Reel.deleteOne({ _id: reel._id })
  await destroyMedia(storage, reel.toObject().media)
}
