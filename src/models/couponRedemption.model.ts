import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { CouponRedemptionDoc } from '../types/documents.js'
import { COUPON_REDEMPTION_STATUSES, COUPON_RELEASE_REASONS, ORDER_NUMBER_PATTERN, ORDER_SOURCES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, moneyField } from './shared.js'

/**
 * CouponRedemption — one record per checkout order that used a coupon
 * promotion, for the signed-in customer who placed it.
 *
 * Lifecycle: `reserved` when the order is placed (awaiting payment) →
 * `redeemed` once its payment is confirmed (the coupon is used up for that
 * customer), or `released` when the order is cancelled, its payment fails, or
 * it is not paid within COUPON_HOLD_MINUTES (the customer may use it again).
 *
 * One use per customer is enforced by MongoDB: the unique partial index
 * `coupon_customer_unique` allows a single reserved-or-redeemed record per
 * (coupon, customer), so two simultaneous checkouts cannot both take it.
 */
export const couponRedemptionSchema = new Schema<CouponRedemptionDoc>(
  {
    couponId: { type: Schema.Types.ObjectId, ref: 'Coupon', required: true, immutable: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, immutable: true },
    orderNumber: { type: String, required: true, immutable: true, match: [ORDER_NUMBER_PATTERN, 'must look like S90-100001'] },
    discountAmount: { ...moneyField(true, 0.01) },
    status: { type: String, required: true, enum: COUPON_REDEMPTION_STATUSES, default: 'reserved' },
    holdsCoupon: { type: Boolean, required: true, default: true },
    reservedAt: { type: Date, required: true, default: () => new Date() },
    redeemedAt: { type: Date },
    releasedAt: { type: Date },
    releaseReason: { type: String, enum: COUPON_RELEASE_REASONS },
    // Admin manual orders hold their coupon until paid or cancelled (no hold timeout). Missing = storefront.
    source: { type: String, enum: ORDER_SOURCES, immutable: true },
  },
  baseSchemaOptions
)

couponRedemptionSchema.pre('validate', function () {
  if (this.holdsCoupon !== (this.status !== 'released')) this.invalidate('holdsCoupon', 'must be true exactly while reserved or redeemed')
})

couponRedemptionSchema.index(
  { couponId: 1, userId: 1 },
  { unique: true, name: 'coupon_customer_unique', partialFilterExpression: { holdsCoupon: true } }
)
couponRedemptionSchema.index({ orderId: 1 }, { unique: true, name: 'order_unique' })
couponRedemptionSchema.index({ userId: 1, status: 1 }, { name: 'customer_status' })
couponRedemptionSchema.index({ status: 1, reservedAt: 1 }, { name: 'status_reserved_at' })

couponRedemptionSchema.plugin(toJSONPlugin)

export type CouponRedemptionDocument = HydratedDocument<CouponRedemptionDoc>
export const CouponRedemption: Model<CouponRedemptionDoc> = model<CouponRedemptionDoc>('CouponRedemption', couponRedemptionSchema)
