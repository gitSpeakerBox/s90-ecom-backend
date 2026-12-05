import type { Types } from 'mongoose'
import { Coupon } from '../models/coupon.model.js'
import { CouponRedemption } from '../models/couponRedemption.model.js'
import type { CouponRedemptionDoc } from '../types/documents.js'
import type { CouponReleaseReason } from '../types/enums.js'
import { logger } from '../utils/logger.js'
import { isDuplicateKeyError } from '../utils/mongoErrors.js'

/**
 * Coupon redemption lifecycle of an order (see checkout.service.ts): called when
 * the order's payment is confirmed or fails, and when the order is cancelled.
 */

/* ───────────── Redemption lifecycle ───────────── */

/**
 * The order's payment was confirmed: its coupon becomes used for that customer
 * (idempotent). A reservation already released (the payment came after the
 * hold time) is taken again unless the customer has used the coupon since.
 */
export async function redeemOrderCoupon(orderId: Types.ObjectId): Promise<void> {
  const now = new Date()
  const record = await CouponRedemption.findOne({ orderId }).lean<CouponRedemptionDoc & { _id: Types.ObjectId }>()
  if (!record || record.status === 'redeemed') return
  try {
    const updated = await CouponRedemption.findOneAndUpdate(
      { _id: record._id, status: record.status },
      { $set: { status: 'redeemed', holdsCoupon: true, redeemedAt: now }, $unset: { releasedAt: 1, releaseReason: 1 } },
      { returnDocument: 'after' }
    )
    if (updated) await Coupon.updateOne({ _id: record.couponId }, { $inc: { usedCount: 1 } })
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err
    logger.warn(`Order ${record.orderNumber} was paid after its coupon hold expired; the customer has used the coupon since.`)
  }
}

/**
 * The order will not be completed (cancelled, payment failed or cancelled):
 * its coupon is released and can be used again. A coupon already redeemed by a
 * cancelled order is given back too.
 */
export async function releaseOrderCoupon(orderId: Types.ObjectId, reason: CouponReleaseReason): Promise<void> {
  const now = new Date()
  const record = await CouponRedemption.findOneAndUpdate(
    { orderId, status: { $in: reason === 'order_cancelled' ? ['reserved', 'redeemed'] : ['reserved'] } },
    { $set: { status: 'released', holdsCoupon: false, releasedAt: now, releaseReason: reason } },
    { returnDocument: 'before' }
  ).lean<CouponRedemptionDoc>()
  if (record?.status === 'redeemed') {
    await Coupon.updateOne({ _id: record.couponId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } })
  }
}
