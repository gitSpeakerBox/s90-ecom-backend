import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { CouponDoc } from '../types/documents.js'
import { DISCOUNT_TYPES, FLAT_COUPON_MIN_ORDER, PRODUCT_TYPES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, imageSchema, localizedTextSchema, moneyField } from './shared.js'

const wholeNumber = { validator: (v: number | undefined) => v === undefined || v === null || Number.isInteger(v), message: 'must be a whole number' }

/**
 * Coupon — percentage or fixed QAR discount. Either a discount code (with
 * optional limits and validity window) or a storefront promotion managed in
 * Admin › Coupons (name, product type, optional category, image), or both.
 * Fixed amounts are stored in QAR and converted to the customer's currency.
 */
export const couponSchema = new Schema<CouponDoc>(
  {
    code: { type: String, trim: true, uppercase: true, minlength: 3, maxlength: 40, match: [/^[A-Z0-9_-]+$/, 'use letters, numbers, - or _'] },
    description: { type: String, trim: true, maxlength: 200 },
    name: { type: localizedTextSchema },
    productTypes: {
      type: [{ type: String, enum: PRODUCT_TYPES }],
      default: undefined,
      validate: { validator: (v: string[] | undefined) => !v || new Set(v).size === v.length, message: 'lists a product type twice' },
    },
    /** Earlier single product type; moved to `productTypes` when the coupon is saved. */
    productType: { type: String, enum: PRODUCT_TYPES },
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    image: { type: imageSchema },
    discountType: { type: String, required: true, enum: DISCOUNT_TYPES },
    value: { ...moneyField(true, 0.01) },
    minSubtotal: { ...moneyField(false) },
    maxDiscount: { ...moneyField(false, 0.01) },
    startsAt: { type: Date },
    endsAt: { type: Date },
    usageLimit: { type: Number, min: 1, validate: wholeNumber },
    usedCount: { type: Number, required: true, default: 0, min: 0, validate: wholeNumber },
    // Uses held by unpaid orders; changed only by atomic $inc (see couponRedemption.service.ts).
    reservedCount: { type: Number, default: 0, min: 0, validate: wholeNumber },
    perCustomerLimit: { type: Number, min: 1, validate: wholeNumber },
    isActive: { type: Boolean, required: true, default: true },
  },
  baseSchemaOptions
)

couponSchema.pre('validate', function () {
  // Coupons saved with a single product type keep it, as a one-item list.
  if (this.productType) {
    if (!this.productTypes?.length) this.productTypes = [this.productType]
    this.productType = undefined
  }
  const types = this.productTypes ?? []
  // An image is optional (older promotions keep the one they were saved with).
  const promotion = Boolean(this.name || types.length)
  if (!promotion && !this.code) this.invalidate('code', 'a coupon needs a code or a name and product type')
  if (promotion) {
    if (!this.name) this.invalidate('name', 'is required')
    if (!types.length) this.invalidate('productTypes', 'choose at least one product type (Jerseys, Shoes, Clothes)')
    // Checked when the discount is set or changed (an older flat coupon can still be switched on / off).
    const discountChanged = this.isNew || this.isModified('discountType') || this.isModified('value') || this.isModified('minSubtotal')
    if (this.discountType === 'fixed' && discountChanged) {
      const min = this.minSubtotal
      if (min === undefined || min === null) this.invalidate('minSubtotal', 'is required for a flat discount')
      else if (min < FLAT_COUPON_MIN_ORDER) this.invalidate('minSubtotal', `must be at least QAR ${FLAT_COUPON_MIN_ORDER}`)
      else if (this.value > min) this.invalidate('value', 'cannot exceed the minimum eligible order amount')
    }
  }
  if (this.categoryId && types.length !== 1) this.invalidate('categoryId', 'a category can only be chosen for one product type')
  if (this.discountType === 'percentage' && this.value > 100) this.invalidate('value', 'a percentage discount cannot exceed 100')
  if (this.discountType === 'fixed' && this.maxDiscount !== undefined && this.maxDiscount !== null) {
    this.invalidate('maxDiscount', 'only applies to percentage discounts')
  }
  if (this.startsAt && this.endsAt && this.endsAt <= this.startsAt) this.invalidate('endsAt', 'must be after startsAt')
  if (this.usageLimit && this.usedCount > this.usageLimit) this.invalidate('usedCount', 'cannot exceed usageLimit')
})

// Codes are unique; promotions without a code are not part of the index.
couponSchema.index({ code: 1 }, { unique: true, name: 'code_unique', partialFilterExpression: { code: { $type: 'string' } } })
// Storefront query: active promotions of a product type.
couponSchema.index({ isActive: 1, productTypes: 1, categoryId: 1 }, { name: 'promotion_types_active', partialFilterExpression: { productTypes: { $exists: true } } })
couponSchema.index({ isActive: 1, endsAt: 1 }, { name: 'active_window' })

couponSchema.plugin(toJSONPlugin)

export type CouponDocument = HydratedDocument<CouponDoc>
export const Coupon: Model<CouponDoc> = model<CouponDoc>('Coupon', couponSchema)
