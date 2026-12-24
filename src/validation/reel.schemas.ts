import { z } from 'zod'
import { PRODUCT_TYPES, REEL_LIMITS } from '../types/enums.js'
import { NOT_EMPTY, partialUpdate } from './common.schemas.js'

/**
 * Admin › Reels Management. The image or video is not part of the body: it is
 * uploaded as a file (multipart field `media`, JSON fields in `data`) and
 * stored in Cloudinary, like banner images. One file per media item.
 */
const reelFields = z.object({
  /** Product category: the product types (Jerseys, Shoes, Clothes). */
  category: z.enum(PRODUCT_TYPES),
  isActive: z.boolean().default(true),
})

export const createReelSchema = reelFields.strict()

/** Partial update; a multipart update may carry only a new media file. */
export const updateReelFieldsSchema = partialUpdate(reelFields).strict()
export const updateReelSchema = updateReelFieldsSchema.refine(...NOT_EMPTY)

/** GET /api/reels?category= — the active media of a product category (one product-page row by default). */
export const reelListQuerySchema = z.object({
  category: z.enum(PRODUCT_TYPES),
  limit: z.coerce.number().int().min(1).max(24).default(REEL_LIMITS.perProductPage),
})

export type CreateReelRequest = z.infer<typeof createReelSchema>
export type UpdateReelRequest = z.infer<typeof updateReelFieldsSchema>
export type ReelListQuery = z.infer<typeof reelListQuerySchema>
