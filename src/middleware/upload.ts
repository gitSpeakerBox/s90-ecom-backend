import type { RequestHandler } from 'express'
import multer from 'multer'
import { LIMITS, REEL_LIMITS } from '../types/enums.js'

/**
 * Multipart parsing for image uploads. Files stay in memory (never written to
 * disk, never stored in MongoDB) and are limited in size and number before
 * any byte reaches Cloudinary. Requests that are not multipart pass through.
 */
const parser = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: LIMITS.imageMaxBytes,
    files: LIMITS.imagesPerProduct,
    fields: 10,
    fieldSize: 256 * 1024,
    parts: LIMITS.imagesPerProduct + 10,
  },
})

/** Several images in the `images` field. */
export const uploadImages: RequestHandler = parser.array('images', LIMITS.imagesPerProduct)

/** Exactly one image in the `image` field (replacement). */
export const uploadImage: RequestHandler = parser.single('image')

/**
 * Admin › Reels Management: one image or video in the `media` field. Videos
 * may be larger than images; the real type and the per-type size limit are
 * checked by the reel service before anything reaches Cloudinary.
 */
export const uploadReelMedia: RequestHandler = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: REEL_LIMITS.videoMaxBytes, files: 1, fields: 5, fieldSize: 64 * 1024, parts: 6 },
}).single('media')
