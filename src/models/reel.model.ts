import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { ReelDoc, ReelMediaDoc } from '../types/documents.js'
import { PRODUCT_TYPES, REEL_MEDIA_TYPES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions } from './shared.js'

/**
 * Reel — an image or video shown in the media row of product pages
 * (Admin › Reels Management). Only the category and the uploaded file are
 * stored: the category is a product type (the same values as Product.type),
 * so a Jerseys item appears on every jersey page, and so on. The file lives
 * in Cloudinary; MongoDB keeps its URL, type and public ID.
 */

const HTTPS_URL = /^https:\/\/\S+$/i

const mediaSchema = new Schema<ReelMediaDoc>(
  {
    type: { type: String, required: true, enum: REEL_MEDIA_TYPES },
    url: { type: String, required: true, trim: true, match: [HTTPS_URL, 'must be an https URL'] },
    publicId: { type: String, trim: true },
    width: { type: Number, min: 1 },
    height: { type: Number, min: 1 },
    duration: { type: Number, min: 0 },
    posterUrl: { type: String, trim: true, match: [HTTPS_URL, 'must be an https URL'] },
  },
  { _id: false }
)

export const reelSchema = new Schema<ReelDoc>(
  {
    category: { type: String, required: true, enum: PRODUCT_TYPES },
    media: { type: mediaSchema, required: true },
    isActive: { type: Boolean, required: true, default: true },
  },
  baseSchemaOptions
)

// Product page: the active media of one category, newest first.
reelSchema.index({ category: 1, isActive: 1, createdAt: -1 }, { name: 'category_active_newest' })

reelSchema.plugin(toJSONPlugin)

export type ReelDocument = HydratedDocument<ReelDoc>
export const Reel: Model<ReelDoc> = model<ReelDoc>('Reel', reelSchema)
