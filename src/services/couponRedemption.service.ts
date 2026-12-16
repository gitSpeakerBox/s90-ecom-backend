import type { ClientSession, Types } from 'mongoose'
import { runInTransaction } from '../db/transaction.js'
import { Coupon } from '../models/coupon.model.js'
import { CouponRedemption } from '../models/couponRedemption.model.js'
import { Order } from '../models/order.model.js'
import type { CouponRedemptionDoc } from '../types/documents.js'
import { COUPON_HOLD_MINUTES, type CouponRedemptionStatus, type CouponReleaseReason } from '../types/enums.js'
import { logger } from '../utils/logger.js'
import { isDuplicateKeyError } from '../utils/mongoErrors.js'

/**
 * Coupon usage of orders (checkout and Admin › Manual Order).
 *
 * Two independent, atomic records:
 *
 * 1. The coupon's counters — `reservedCount` (held by unpaid orders) and
 *    `usedCount` (paid orders). Together they never exceed `usageLimit`:
 *    a use is reserved with ONE conditional update (`reserveCouponUse`), so two
 *    simultaneous orders cannot both take the last use. The counters change only
 *    when an order's `discount.couponStatus` changes (reserved → redeemed /
 *    released, redeemed → released, released → redeemed). That change is a
 *    conditional update on the order itself, so each order moves the counters
 *    exactly once, however often a payment confirmation or cancellation repeats.
 *
 * 2. The per-customer hold (`CouponRedemption`, one reserved-or-redeemed record
 *    per coupon + customer, enforced by a unique index) — "one use per customer".
 *
 * Unpaid checkout orders hold their coupon for COUPON_HOLD_MINUTES; after that the
 * hold is released (`releaseStaleReservations`). Manual orders (Admin) hold their
 * coupon until they are paid, cancelled or their payment fails.
 */

type CouponState = CouponRedemptionStatus
type CounterField = 'reservedCount' | 'usedCount'

const HOLD_MS = COUPON_HOLD_MINUTES * 60 * 1000
const sessionOption = (session: ClientSession | null) => (session ? { session } : {})

/** Counter changes of each order coupon-status transition. */
const COUNTER_CHANGES: Partial<Record<`${CouponState}>${CouponState}`, Partial<Record<CounterField, 1 | -1>>>> = {
  'reserved>redeemed': { reservedCount: -1, usedCount: 1 },
  'reserved>released': { reservedCount: -1 },
  'redeemed>released': { usedCount: -1 },
  // Paid after its hold expired: the use is counted again (the payment already happened).
  'released>redeemed': { usedCount: 1 },
}

/**
 * Takes one use of the coupon for a new unpaid order — only while paid plus
 * reserved uses stay below `usageLimit` (no limit: always). Atomic: of two
 * simultaneous orders for the last use, only one succeeds. False = fully used.
 */
export async function reserveCouponUse(couponId: Types.ObjectId, session: ClientSession | null): Promise<boolean> {
  const result = await Coupon.updateOne(
    {
      _id: couponId,
      $or: [
        { usageLimit: { $exists: false } },
        { usageLimit: null },
        { $expr: { $lt: [{ $add: [{ $ifNull: ['$usedCount', 0] }, { $ifNull: ['$reservedCount', 0] }] }, '$usageLimit'] } },
      ],
    },
    { $inc: { reservedCount: 1 } },
    sessionOption(session)
  )
  return result.modifiedCount === 1
}

/** Undoes `reserveCouponUse` when the order could not be saved and no transaction rolled it back. */
export async function unreserveCouponUse(couponId: Types.ObjectId): Promise<void> {
  await Coupon.updateOne({ _id: couponId, reservedCount: { $gt: 0 } }, { $inc: { reservedCount: -1 } })
}

/** Applies counter changes; a decrement never takes a counter below 0 (logged instead — it would mean an earlier inconsistency). */
async function applyCounterChange(couponId: Types.ObjectId, change: Partial<Record<CounterField, 1 | -1>>, session: ClientSession | null): Promise<void> {
  const guard = Object.fromEntries(Object.entries(change).filter(([, by]) => by < 0).map(([field]) => [field, { $gt: 0 }]))
  const result = await Coupon.updateOne({ _id: couponId, ...guard }, { $inc: change }, sessionOption(session))
  if (result.matchedCount === 0) {
    logger.warn(`Coupon ${String(couponId)}: counter change ${JSON.stringify(change)} skipped (coupon deleted or counter already 0).`)
  }
}

/**
 * Moves an order's coupon status from one of `from` to `to` and adjusts the
 * coupon's counters accordingly — once per actual change. Returns the previous
 * status, or null when the order has no coupon status or was not in `from`.
 */
async function moveOrderCoupon(orderId: Types.ObjectId, from: CouponState[], to: CouponState): Promise<CouponState | null> {
  return runInTransaction(async (session) => {
    const before = await Order.findOneAndUpdate(
      { _id: orderId, 'discount.couponStatus': { $in: from } },
      { $set: { 'discount.couponStatus': to } },
      { returnDocument: 'before', projection: { discount: 1 }, ...sessionOption(session) }
    ).lean<{ discount?: { couponId?: Types.ObjectId; couponStatus?: CouponState } }>()
    const previous = before?.discount?.couponStatus
    const couponId = before?.discount?.couponId
    if (!previous || !couponId) return null
    const change = COUNTER_CHANGES[`${previous}>${to}`]
    if (change) await applyCounterChange(couponId, change, session)
    return previous
  })
}

/** Orders placed before coupon reservations existed have a coupon but no `couponStatus`; their counters follow the old rule. */
async function isLegacyCouponOrder(orderId: Types.ObjectId): Promise<boolean> {
  const order = await Order.findById(orderId, { discount: 1 }).lean<{ discount?: { couponId?: Types.ObjectId; couponStatus?: CouponState } }>()
  return Boolean(order?.discount?.couponId && !order.discount.couponStatus)
}

/* ───────────── Payment confirmed / order ended ───────────── */

/**
 * The order's payment was confirmed: its coupon use counts as used (idempotent)
 * and the customer's hold becomes "redeemed". A hold already released (paid after
 * the hold time) is taken again unless the customer has used the coupon since.
 */
export async function redeemOrderCoupon(orderId: Types.ObjectId): Promise<void> {
  const legacy = await isLegacyCouponOrder(orderId)
  if (!legacy) await moveOrderCoupon(orderId, ['reserved', 'released'], 'redeemed')

  const now = new Date()
  const record = await CouponRedemption.findOne({ orderId }).lean<CouponRedemptionDoc & { _id: Types.ObjectId }>()
  if (!record || record.status === 'redeemed') return
  try {
    const updated = await CouponRedemption.findOneAndUpdate(
      { _id: record._id, status: record.status },
      { $set: { status: 'redeemed', holdsCoupon: true, redeemedAt: now }, $unset: { releasedAt: 1, releaseReason: 1 } },
      { returnDocument: 'after' }
    )
    // Old rule for orders without a coupon status: the use is counted when paid.
    if (updated && legacy) await Coupon.updateOne({ _id: record.couponId }, { $inc: { usedCount: 1 } })
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err
    logger.warn(`Order ${record.orderNumber} was paid after its coupon hold expired; the customer has used the coupon since.`)
  }
}

/**
 * The order will not be completed (cancelled, payment failed or cancelled): its
 * coupon use is given back and the customer may use the coupon again. A coupon
 * already used by an order that is then cancelled is given back too.
 */
export async function releaseOrderCoupon(orderId: Types.ObjectId, reason: CouponReleaseReason): Promise<void> {
  const from: CouponState[] = reason === 'order_cancelled' ? ['reserved', 'redeemed'] : ['reserved']
  const legacy = await isLegacyCouponOrder(orderId)
  if (!legacy) await moveOrderCoupon(orderId, from, 'released')

  const record = await CouponRedemption.findOneAndUpdate(
    { orderId, status: { $in: from } },
    { $set: { status: 'released', holdsCoupon: false, releasedAt: new Date(), releaseReason: reason } },
    { returnDocument: 'before' }
  ).lean<CouponRedemptionDoc>()
  if (legacy && record?.status === 'redeemed') {
    await Coupon.updateOne({ _id: record.couponId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } })
  }
}

/**
 * Unpaid checkout orders keep their coupon for COUPON_HOLD_MINUTES; after that the
 * customer's hold and the order's reserved use are released (the coupon is free
 * again). Runs lazily before coupons are listed or applied (no background job).
 */
export async function releaseStaleReservations(filter: { userId?: Types.ObjectId; couponId?: Types.ObjectId } = {}): Promise<void> {
  const cutoff = new Date(Date.now() - HOLD_MS)
  const stale = await CouponRedemption.find({ ...filter, status: 'reserved', reservedAt: { $lt: cutoff }, source: { $ne: 'admin_manual' } }, { orderId: 1 })
    .limit(200)
    .lean<{ _id: Types.ObjectId; orderId: Types.ObjectId }[]>()
  for (const { _id, orderId } of stale) {
    const released = await CouponRedemption.updateOne(
      { _id, status: 'reserved' },
      { $set: { status: 'released', holdsCoupon: false, releasedAt: new Date(), releaseReason: 'payment_timeout' } }
    )
    if (released.modifiedCount === 1) await moveOrderCoupon(orderId, ['reserved'], 'released')
  }
}

const SWEEP_INTERVAL_MS = 30 * 1000
let lastSweep = 0
let sweeping: Promise<void> | null = null

/**
 * Releases every customer's expired checkout holds, at most once per 30 seconds
 * per process (one indexed query when there is nothing to release), so the
 * coupons' `reservedCount` stays current without a background job.
 */
export function releaseExpiredHolds(): Promise<void> {
  if (sweeping) return sweeping
  if (Date.now() - lastSweep < SWEEP_INTERVAL_MS) return Promise.resolve()
  lastSweep = Date.now()
  sweeping = releaseStaleReservations()
    .catch((err: unknown) => logger.warn(`Releasing expired coupon holds failed: ${err instanceof Error ? err.message : String(err)}`))
    .finally(() => {
      sweeping = null
    })
  return sweeping
}
