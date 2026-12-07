import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { CartDoc, CartLineDoc, CartSelectionDoc } from '../types/documents.js'
import { JERSEY_ADD_ONS, JERSEY_VERSIONS, LIMITS } from '../types/enums.js'
import { baseSchemaOptions } from './shared.js'

/**
 * Cart — one document per signed-in customer, owned by the account ID
 * (`userId`, never the email). Guests keep their cart in their own browser.
 * Prices stored here are display only: quotes and orders are always priced
 * from the products in MongoDB.
 */

const selectionSchema = new Schema<CartSelectionDoc>(
  {
    version: { type: String, enum: JERSEY_VERSIONS },
    addOn: { type: String, enum: JERSEY_ADD_ONS },
    nameNumber: {
      type: new Schema({ name: { type: String, maxlength: 14 }, number: { type: String, maxlength: 2 } }, { _id: false }),
      default: undefined,
    },
    badgeIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Badge' }], default: undefined },
  },
  { _id: false }
)

const lineSchema = new Schema<CartLineDoc>(
  {
    productSlug: { type: String, required: true, maxlength: LIMITS.slugMax },
    productId: { type: Schema.Types.ObjectId, ref: 'Product' },
    size: { type: String, default: '', maxlength: 10 },
    quantity: { type: Number, required: true, min: 1, max: LIMITS.quantityMax },
    selection: { type: selectionSchema, default: undefined },
    options: { type: [String], default: [] },
    price: { type: Number, required: true, min: 0, max: LIMITS.priceMax },
    name: { type: String, maxlength: 300 },
    image: { type: String, maxlength: 2000 },
    brandOrTeam: { type: String, maxlength: LIMITS.nameMax },
    addedAt: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false }
)

export const cartSchema = new Schema<CartDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    items: {
      type: [lineSchema],
      default: [],
      validate: { validator: (v: unknown[]) => v.length <= LIMITS.orderItemsMax, message: `at most ${LIMITS.orderItemsMax} lines` },
    },
    rev: { type: Number, required: true, default: 0 },
  },
  baseSchemaOptions
)

cartSchema.index({ userId: 1 }, { unique: true, name: 'user_unique' })

export type CartDocument = HydratedDocument<CartDoc>
export const Cart: Model<CartDoc> = model<CartDoc>('Cart', cartSchema)
