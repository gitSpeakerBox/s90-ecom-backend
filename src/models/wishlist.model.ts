import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { WishlistDoc, WishlistItemDoc } from '../types/documents.js'
import { LIMITS } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions } from './shared.js'

/** Wishlist — one document per user, listing saved products. */

const itemSchema = new Schema<WishlistItemDoc>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    addedAt: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false }
)

export const wishlistSchema = new Schema<WishlistDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    items: {
      type: [itemSchema],
      default: [],
      validate: { validator: (v: unknown[]) => v.length <= LIMITS.wishlistMax, message: `at most ${LIMITS.wishlistMax} items` },
    },
  },
  baseSchemaOptions
)

wishlistSchema.pre('validate', function () {
  const ids = this.items.map((i) => String(i.productId))
  if (new Set(ids).size !== ids.length) this.invalidate('items', 'a product can only be saved once')
})

wishlistSchema.index({ userId: 1 }, { unique: true, name: 'user_unique' })
wishlistSchema.index({ 'items.productId': 1 }, { name: 'product' })

wishlistSchema.plugin(toJSONPlugin)

export type WishlistDocument = HydratedDocument<WishlistDoc>
export const Wishlist: Model<WishlistDoc> = model<WishlistDoc>('Wishlist', wishlistSchema)
