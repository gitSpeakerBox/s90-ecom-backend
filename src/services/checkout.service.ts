import { createHash } from 'node:crypto'
import { Types, type ClientSession } from 'mongoose'
import { runInTransaction, usesTransactions } from '../db/transaction.js'
import { CheckoutSubmission } from '../models/checkoutSubmission.model.js'
import { CouponRedemption } from '../models/couponRedemption.model.js'
import { nextOrderNumber } from '../models/counter.model.js'
import { Order } from '../models/order.model.js'
import type { UserDocument } from '../models/user.model.js'
import type { CouponRedemptionDoc } from '../types/documents.js'
import type { CheckoutCouponsRequest, CreateOrderRequest } from '../types/dto/requests.js'
import { BASE_CURRENCY } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { roundMoney } from '../utils/money.js'
import { isDuplicateKeyError } from '../utils/mongoErrors.js'
import {
  COUPON_MESSAGES,
  couponByCode,
  couponLines,
  evaluateCoupon,
  fullyUsed,
  loadActivePromotions,
  type ActivePromotion,
  type CouponEvaluation,
  type LeanCoupon,
  type StorefrontCoupon,
} from './coupon.service.js'
import { releaseExpiredHolds, releaseStaleReservations, reserveCouponUse, unreserveCouponUse } from './couponRedemption.service.js'
import { priceOrderItems } from './order.service.js'
import { shippingForOrder } from './setting.service.js'

/**
 * Storefront checkout: the coupon list of the Order Summary, placing an order,
 * and the coupon's redemption lifecycle.
 *
 * Coupons (Admin › Coupons) are applied by the server only: the browser sends
 * the coupon ID (dropdown) or the code the customer typed, and the cart's choices; the eligible amount, the
 * minimum check and the discount are calculated here from the saved coupon and
 * the prices stored in MongoDB (rules shared with Admin › Manual Order, see
 * coupon.service `evaluateCoupon`).
 *
 * Usage limit: placing the order reserves one of the coupon's uses atomically
 * (`reserveCouponUse`: paid + reserved uses never exceed `usageLimit`).
 *
 * One use per customer: using a coupon needs a signed-in customer. Placing the
 * order RESERVES the coupon (CouponRedemption, atomic unique index per
 * coupon + customer). It is REDEEMED (used up) only when the order's payment is
 * confirmed, and RELEASED when the order is cancelled, its payment fails, or it
 * stays unpaid for COUPON_HOLD_MINUTES.
 */

export type CouponOptionStatus = 'available' | 'below_minimum' | 'no_eligible_items' | 'pending_order' | 'sign_in_required' | 'fully_used'

/** A coupon as the checkout shows it. Code-only coupons have no image and apply to every product. */
export type CheckoutCouponView = StorefrontCoupon

export type CheckoutCouponOption = CheckoutCouponView &
  Omit<CouponEvaluation, 'reason'> & {
    status: CouponOptionStatus
    /** Applied by typing its code (not one of the listed promotions). */
    viaCode?: true
  }

/** A coupon the checkout can apply: the stored coupon and what the customer sees of it. */
type CheckoutCoupon = ActivePromotion

/* ───────────── Redemption records ───────────── */

/** The customer's reserved / redeemed coupon IDs (their expired holds released first). */
async function heldCoupons(userId: Types.ObjectId): Promise<Map<string, CouponRedemptionDoc['status']>> {
  await releaseStaleReservations({ userId })
  const held = await CouponRedemption.find({ userId, holdsCoupon: true }, { couponId: 1, status: 1 }).lean<{ couponId: Types.ObjectId; status: CouponRedemptionDoc['status'] }[]>()
  return new Map(held.map((h) => [String(h.couponId), h.status]))
}

/* ───────────── Finding a coupon (dropdown ID or typed code) ───────────── */

const couponError = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(status, code, message, { field: 'couponId', ...details })

/** Status of a coupon for this customer and cart (one rule for the list, Apply and the order). */
function statusFor(coupon: LeanCoupon, reason: CouponEvaluation['reason'], holding: CouponRedemptionDoc['status'] | undefined, customer: UserDocument | null): CouponOptionStatus {
  // The customer's own unpaid order may hold the last use: say so, rather than "fully used".
  if (holding === 'reserved') return 'pending_order'
  if (fullyUsed(coupon)) return 'fully_used'
  return reason ?? (customer ? 'available' : 'sign_in_required')
}

/* ───────────── Coupon list of the Order Summary ───────────── */

/**
 * POST /api/checkout/coupons — every active coupon promotion with its status
 * for this cart: available (selectable, with its discount), below its minimum
 * (with the amount still needed), no eligible products, held by an unpaid
 * order, or sign-in required. Coupons the customer has already used are left out.
 * With `code` (a coupon applied by typing it), that coupon is included too,
 * so its discount follows the cart.
 */
export async function listCheckoutCoupons(input: CheckoutCouponsRequest, customer: UserDocument | null): Promise<CheckoutCouponOption[]> {
  await releaseExpiredHolds()
  const [promotions, priced, held] = await Promise.all([
    loadActivePromotions(),
    priceOrderItems(input.items, { strict: false }),
    customer ? heldCoupons(customer._id) : Promise.resolve(new Map<string, CouponRedemptionDoc['status']>()),
  ])
  const lines = couponLines(priced.items, priced.categoryIds)
  const entries: (CheckoutCoupon & { viaCode?: true })[] = [...promotions]
  if (input.code) {
    const typed = await couponByCode(input.code, promotions)
    if (typed.ok && !entries.some((e) => e.view.id === typed.entry.view.id)) entries.push({ ...typed.entry, viaCode: true })
  }
  const options: CheckoutCouponOption[] = []
  for (const { coupon, view, viaCode } of entries) {
    const holding = held.get(view.id)
    if (holding === 'redeemed') continue
    const { reason, ...evaluation } = evaluateCoupon(coupon, lines)
    options.push({ ...view, ...evaluation, status: statusFor(coupon, reason, holding, customer), ...(viaCode ? { viaCode } : {}) })
  }
  return options
}

/**
 * POST /api/checkout/coupons/apply — the coupon code the customer typed,
 * checked like an order would check it: it exists, is active and in its
 * dates, applies to the cart's product types / category, the eligible
 * subtotal reaches its minimum, and the customer has not used it. Answers the
 * coupon with its discount, or an error with a clear message.
 */
export async function applyCouponCode(input: CheckoutCouponsRequest & { code: string }, customer: UserDocument | null): Promise<CheckoutCouponOption> {
  await releaseExpiredHolds()
  const promotions = await loadActivePromotions()
  const typed = await couponByCode(input.code, promotions)
  if (!typed.ok) {
    throw typed.reason === 'missing'
      ? couponError(404, 'COUPON_NOT_FOUND', COUPON_MESSAGES.notFound, { field: 'couponCode' })
      : couponError(422, 'COUPON_UNAVAILABLE', COUPON_MESSAGES.unavailable, { field: 'couponCode' })
  }
  if (!customer) throw couponError(401, 'COUPON_SIGN_IN_REQUIRED', COUPON_MESSAGES.signIn, { field: 'couponCode' })
  const { coupon, view } = typed.entry
  const [priced, held] = await Promise.all([priceOrderItems(input.items, { strict: false }), heldCoupons(customer._id)])
  const holding = held.get(view.id)
  if (holding === 'redeemed') throw couponError(409, 'COUPON_ALREADY_USED', COUPON_MESSAGES.alreadyUsed, { field: 'couponCode' })
  const { reason, ...evaluation } = evaluateCoupon(coupon, couponLines(priced.items, priced.categoryIds))
  const status = statusFor(coupon, reason, holding, customer)
  if (status === 'pending_order') throw couponError(409, 'COUPON_PENDING_ORDER', COUPON_MESSAGES.pendingOrder, { field: 'couponCode' })
  if (status === 'below_minimum') {
    throw couponError(422, 'COUPON_NOT_ELIGIBLE', COUPON_MESSAGES.belowMinimum, { field: 'couponCode', reason, shortfall: evaluation.shortfall, eligibleSubtotal: evaluation.eligibleSubtotal })
  }
  if (status === 'no_eligible_items') throw couponError(422, 'COUPON_NOT_ELIGIBLE', COUPON_MESSAGES.noEligibleItems, { field: 'couponCode', reason, shortfall: 0, eligibleSubtotal: 0 })
  if (status !== 'available') throw couponError(422, 'COUPON_UNAVAILABLE', COUPON_MESSAGES.unavailable, { field: 'couponCode' })
  const listed = promotions.some((p) => p.view.id === view.id)
  return { ...view, ...evaluation, status, ...(listed ? {} : { viaCode: true as const }) }
}

/* ───────────── Placing an order ───────────── */

export interface PlacedCheckoutOrder {
  orderNumber: string
  subtotal: number
  discount: { amount: number; couponId: string | null; couponName: { en: string; ar: string } | null }
  shippingFee: number
  total: number
  currency: typeof BASE_CURRENCY
  paymentStatus: 'pending'
}

/**
 * POST /api/checkout/orders — prices the order from MongoDB, applies the
 * chosen coupon (re-checked here), and saves it awaiting payment. With a
 * coupon, the order, one of the coupon's uses and the customer's hold are
 * written together (one transaction; without a replica set each write is
 * undone by hand if a later one fails).
 *
 * The display currency comes from the delivery country (Qatar: always QAR);
 * the browser's `displayCurrency` is not used.
 */
export async function placeCheckoutOrder(input: CreateOrderRequest, customer: UserDocument | null): Promise<PlacedCheckoutOrder> {
  const { items, categoryIds } = await priceOrderItems(input.items)
  const subtotal = roundMoney(items.reduce((s, i) => s + i.lineTotal, 0))
  const units = items.reduce((s, i) => s + i.quantity, 0)
  const shipping = await shippingForOrder(input.shippingAddress.countryCode, units)
  const shippingFee = shipping.fee

  let applied: { promotion: CheckoutCoupon; amount: number } | null = null
  if (input.couponId || input.couponCode) {
    if (!customer) throw couponError(401, 'COUPON_SIGN_IN_REQUIRED', COUPON_MESSAGES.signIn)
    await releaseExpiredHolds()
    let promotion: CheckoutCoupon | undefined
    if (input.couponCode) {
      const typed = await couponByCode(input.couponCode)
      if (!typed.ok) {
        throw typed.reason === 'missing'
          ? couponError(404, 'COUPON_NOT_FOUND', COUPON_MESSAGES.notFound)
          : couponError(422, 'COUPON_UNAVAILABLE', COUPON_MESSAGES.unavailable)
      }
      promotion = typed.entry
    } else {
      promotion = (await loadActivePromotions()).find((p) => p.view.id === input.couponId)
      if (!promotion) throw couponError(422, 'COUPON_INVALID', COUPON_MESSAGES.unavailable)
      if (fullyUsed(promotion.coupon)) throw couponError(422, 'COUPON_INVALID', COUPON_MESSAGES.unavailable)
    }
    await releaseStaleReservations({ userId: customer._id, couponId: promotion.coupon._id })
    const held = await CouponRedemption.findOne({ couponId: promotion.coupon._id, userId: customer._id, holdsCoupon: true }, { status: 1 }).lean<{ status: string }>()
    if (held?.status === 'redeemed') throw couponError(409, 'COUPON_ALREADY_USED', COUPON_MESSAGES.alreadyUsed)
    if (held) throw couponError(409, 'COUPON_PENDING_ORDER', COUPON_MESSAGES.pendingOrder)
    const evaluation = evaluateCoupon(promotion.coupon, couponLines(items, categoryIds))
    if (!evaluation.eligible) {
      throw couponError(
        422,
        'COUPON_NOT_ELIGIBLE',
        evaluation.reason === 'below_minimum' ? COUPON_MESSAGES.belowMinimum : COUPON_MESSAGES.noEligibleItems,
        { reason: evaluation.reason, shortfall: evaluation.shortfall, eligibleSubtotal: evaluation.eligibleSubtotal }
      )
    }
    applied = { promotion, amount: evaluation.discount }
  }

  const discount = applied?.amount ?? 0
  const total = roundMoney(subtotal - discount + shippingFee)
  const orderId = new Types.ObjectId()
  // Numbered inside the transaction (per delivery country), so only a saved order uses a number.
  let orderNumber = ''
  const now = new Date()
  const couponName = applied ? { en: applied.promotion.view.name.en, ar: applied.promotion.view.name.ar } : null

  // What has been written so far (undone by hand when transactions are not available).
  const written = { useReserved: false, holdCreated: false }
  const write = async (session: ClientSession | null) => {
    orderNumber = await nextOrderNumber(input.shippingAddress.countryCode, session)
    if (applied && customer) {
      // One of the coupon's uses: atomic, so two orders cannot both take the last one.
      if (!(await reserveCouponUse(applied.promotion.coupon._id, session))) {
        throw couponError(422, 'COUPON_UNAVAILABLE', COUPON_MESSAGES.unavailable)
      }
      written.useReserved = true
      // The unique index (coupon, customer) makes this the single atomic claim of the coupon for this customer.
      await CouponRedemption.create(
        [{ couponId: applied.promotion.coupon._id, userId: customer._id, orderId, orderNumber, discountAmount: applied.amount, status: 'reserved', holdsCoupon: true, reservedAt: now, source: 'storefront' }],
        { session }
      )
      written.holdCreated = true
    }
    await Order.create(
      [
        {
          _id: orderId,
          orderNumber,
          userId: customer?._id ?? null,
          contact: { email: input.contact.email, ...(input.contact.phone ? { phone: input.contact.phone } : {}) },
          items,
          subtotal,
          discount: {
            amount: discount,
            ...(applied
              ? {
                  couponId: applied.promotion.coupon._id,
                  couponName: couponName ?? undefined,
                  couponStatus: 'reserved',
                  ...(applied.promotion.coupon.code ? { couponCode: applied.promotion.coupon.code } : {}),
                }
              : {}),
          },
          shippingFee,
          total,
          currency: BASE_CURRENCY,
          displayCurrency: shipping.displayCurrency,
          exchangeRate: shipping.exchangeRate,
          status: 'processing',
          statusHistory: [{ status: 'processing', changedAt: now, note: 'Order placed at checkout' }],
          // Marked paid only by a confirmed payment (confirmOrderPayment).
          paymentStatus: 'pending',
          paymentMethod: input.paymentMethod,
          shippingAddress: input.shippingAddress,
          source: 'storefront',
        },
      ],
      { session }
    )
  }

  try {
    await runInTransaction(write)
  } catch (err) {
    // Without a replica set (local development) nothing is rolled back automatically.
    if (applied && !(await usesTransactions().catch(() => false))) {
      if (written.holdCreated) await CouponRedemption.deleteOne({ orderId, status: 'reserved' }).catch(() => undefined)
      if (written.useReserved) await unreserveCouponUse(applied.promotion.coupon._id).catch(() => undefined)
    }
    if (applied && isDuplicateKeyError(err)) {
      throw couponError(409, 'COUPON_ALREADY_USED', COUPON_MESSAGES.alreadyUsed)
    }
    throw err
  }

  return {
    orderNumber,
    subtotal,
    discount: { amount: discount, couponId: applied ? applied.promotion.view.id : null, couponName },
    shippingFee,
    total,
    currency: BASE_CURRENCY,
    paymentStatus: 'pending',
  }
}

/* ───────────── Duplicate submissions (Idempotency-Key) ───────────── */

/** A repeat of a completed submission is answered with the same order for this long. */
const COMPLETED_TTL_MS = 24 * 60 * 60 * 1000
/** A submission still pending after this long (server stopped mid-request) may be retried. */
const PENDING_TTL_MS = 2 * 60 * 1000
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{16,128}$/

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

export interface PlacedOnce {
  order: PlacedCheckoutOrder
  /** True when this answers a repeat of an order already placed. */
  replayed: boolean
}

/**
 * Places the order once per `Idempotency-Key` (header sent by the storefront for
 * each order attempt). A repeat of the same request — double click, network
 * retry — gets the order already placed instead of a second order; a repeat
 * while the first is still running is answered 409; the same key with a
 * different order is refused (422). Without a key the order is placed normally
 * (older clients). Keys are stored hashed, per customer.
 */
export async function placeCheckoutOrderOnce(input: CreateOrderRequest, customer: UserDocument | null, key: string | undefined): Promise<PlacedOnce> {
  if (key === undefined) return { order: await placeCheckoutOrder(input, customer), replayed: false }
  if (!IDEMPOTENCY_KEY.test(key)) {
    throw new AppError(400, 'IDEMPOTENCY_KEY_INVALID', 'The Idempotency-Key header must be 16–128 letters, digits or - _ . :')
  }
  const id = sha256(`checkout-order:${customer ? String(customer._id) : 'guest'}:${key}`)
  const fingerprint = sha256(JSON.stringify(input))
  const now = new Date()
  const pending = { fingerprint, status: 'pending' as const, expiresAt: new Date(now.getTime() + PENDING_TTL_MS) }

  try {
    await CheckoutSubmission.create({ _id: id, ...pending })
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err
    const existing = await CheckoutSubmission.findById(id).lean()
    const expired = !existing || existing.expiresAt.getTime() <= now.getTime()
    if (!expired && existing.fingerprint !== fingerprint) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This order request does not match the earlier request with the same Idempotency-Key.')
    }
    if (!expired && existing.status === 'completed') return { order: existing.response as PlacedCheckoutOrder, replayed: true }
    if (!expired) throw new AppError(409, 'ORDER_SUBMISSION_IN_PROGRESS', 'This order is already being placed. Please wait a moment.')
    // An expired record: take it over (atomic — only one retry wins).
    const taken = await CheckoutSubmission.findOneAndUpdate({ _id: id, expiresAt: { $lte: now } }, { $set: pending, $unset: { response: 1 } }, { returnDocument: 'after' }).lean()
    if (!taken) throw new AppError(409, 'ORDER_SUBMISSION_IN_PROGRESS', 'This order is already being placed. Please wait a moment.')
  }

  let order: PlacedCheckoutOrder
  try {
    order = await placeCheckoutOrder(input, customer)
  } catch (err) {
    // Not placed: the same key may be used again.
    await CheckoutSubmission.deleteOne({ _id: id, status: 'pending' }).catch(() => undefined)
    throw err
  }
  await CheckoutSubmission.updateOne({ _id: id }, { $set: { status: 'completed', response: order, expiresAt: new Date(Date.now() + COMPLETED_TTL_MS) } }).catch(() => undefined)
  return { order, replayed: false }
}
