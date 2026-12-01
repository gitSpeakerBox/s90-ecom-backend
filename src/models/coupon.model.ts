import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { CouponDoc } from '../types/documents.js'
import { DISCOUNT_TYPES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, moneyField } from './shared.js'

const wholeNumber = { validator: (v: number | undefined) => v === undefined || v === null || Number.isInteger(v), message: 'must be a whole number' }

/** Coupon — percentage or fixed QAR discount codes, with optional limits and validity window. */
export const couponSchema = new Schema<CouponDoc>(
  {
    code: { type: String, required: true, trim: true, uppercase: true, minlength: 3, maxlength: 40, match: [/^[A-Z0-9_-]+$/, 'use letters, numbers, - or _'] },
    description: { type: String, trim: true, maxlength: 200 },
    discountType: { type: String, required: true, enum: DISCOUNT_TYPES },
    value: { ...moneyField(true, 0.01) },
    minSubtotal: { ...moneyField(false) },
    maxDiscount: { ...moneyField(false, 0.01) },
    startsAt: { type: Date },
    endsAt: { type: Date },
    usageLimit: { type: Number, min: 1, validate: wholeNumber },
    usedCount: { type: Number, required: true, default: 0, min: 0, validate: wholeNumber },
    perCustomerLimit: { type: Number, min: 1, validate: wholeNumber },
    isActive: { type: Boolean, required: true, default: true },
  },
  baseSchemaOptions
)

couponSchema.pre('validate', function () {
  if (this.discountType === 'percentage' && this.value > 100) this.invalidate('value', 'a percentage discount cannot exceed 100')
  if (this.discountType === 'fixed' && this.maxDiscount !== undefined && this.maxDiscount !== null) {
    this.invalidate('maxDiscount', 'only applies to percentage discounts')
  }
  if (this.startsAt && this.endsAt && this.endsAt <= this.startsAt) this.invalidate('endsAt', 'must be after startsAt')
  if (this.usageLimit && this.usedCount > this.usageLimit) this.invalidate('usedCount', 'cannot exceed usageLimit')
})

couponSchema.index({ code: 1 }, { unique: true, name: 'code_unique' })
couponSchema.index({ isActive: 1, endsAt: 1 }, { name: 'active_window' })

couponSchema.plugin(toJSONPlugin)

export type CouponDocument = HydratedDocument<CouponDoc>
export const Coupon: Model<CouponDoc> = model<CouponDoc>('Coupon', couponSchema)
