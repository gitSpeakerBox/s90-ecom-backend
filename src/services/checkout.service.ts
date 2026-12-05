import { Types, type ClientSession } from 'mongoose'
import { runInTransaction } from '../db/transaction.js'
import { Category } from '../models/category.model.js'
import { Coupon } from '../models/coupon.model.js'
import { CouponRedemption } from '../models/couponRedemption.model.js'
import { nextOrderNumber } from '../models/counter.model.js'
import { Order } from '../models/order.model.js'
import type { UserDocument } from '../models/user.model.js'
import type { CouponRedemptionDoc, OrderItemDoc } from '../types/documents.js'
import type { CheckoutCouponsRequest, CreateOrderRequest } from '../types/dto/requests.js'
import { BASE_CURRENCY, COUPON_HOLD_MINUTES, PRODUCT_TYPES } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { roundMoney } from '../utils/money.js'
import { isDuplicateKeyError } from '../utils/mongoErrors.js'
import { loadActivePromotions, typesOf, type ActivePromotion, type LeanCoupon, type StorefrontCoupon } from './coupon.service.js'
import { priceOrderItems, shippingInBase } from './order.service.js'

/**
 * Storefront checkout: the coupon list of the Order Summary, placing an order,
 * and the coupon's redemption lifecycle.
 *
 * Coupons (Admin › Coupons) are applied by the server only: the browser sends
 * the coupon ID (dropdown) or the code the customer typed, and the cart's choices; the eligible amount, the
 * minimum check and the discount are calculated here from the saved coupon and
 * the prices stored in MongoDB.
 *
 * Eligibility: only lines of the coupon's product types (and its category,
 * when it has one) count. Their subtotal — before shipping — must reach the
 * coupon's minimum; the discount applies to those lines only (percentage of
 * them, or the flat amount, never more than them).
 *
 * One use per customer: using a coupon needs a signed-in customer. Placing the
 * order RESERVES the coupon (CouponRedemption, atomic unique index per
 * coupon + customer). It is REDEEMED (used up) only when the order's payment is
 * confirmed (`confirmOrderPayment`), and RELEASED when the order is cancelled,
 * its payment fails, or it stays unpaid for COUPON_HOLD_MINUTES.
 */

type LineForCoupon = { productType: OrderItemDoc['productType']; categoryIds: string[]; lineTotal: number }

export type CouponOptionStatus = 'available' | 'below_minimum' | 'no_eligible_items' | 'pending_order' | 'sign_in_required' | 'fully_used'

export interface CouponEvaluation {
  eligible: boolean
  reason: 'below_minimum' | 'no_eligible_items' | null
  /** Subtotal of the cart lines the coupon applies to (QAR, before shipping). */
  eligibleSubtotal: number
  /** Discount for this cart (QAR); 0 when not eligible. */
  discount: number
  /** Amount still needed to reach the minimum (QAR); 0 when reached. */
  shortfall: number
}

/** A coupon as the checkout shows it. Code-only coupons have no image and apply to every product. */
export type CheckoutCouponView = StorefrontCoupon

export type CheckoutCouponOption = CheckoutCouponView &
  Omit<CouponEvaluation, 'reason'> & {
    status: CouponOptionStatus
    /** Applied by typing its code (not one of the listed promotions). */
    viaCode?: true
  }

/** A coupon the checkout can apply: the stored coupon and what the customer sees of it. */
interface CheckoutCoupon {
  coupon: LeanCoupon
  view: CheckoutCouponView
}

const HOLD_MS = COUPON_HOLD_MINUTES * 60 * 1000

/** The coupon's discount for these lines, calculated from the saved coupon only. */
export function evaluateCoupon(coupon: Pick<LeanCoupon, 'productTypes' | 'productType' | 'categoryId' | 'discountType' | 'value' | 'minSubtotal' | 'maxDiscount'>, lines: readonly LineForCoupon[]): CouponEvaluation {
  // A code-only coupon (no product types) applies to every product.
  const types = typesOf(coupon)
  const categoryId = coupon.categoryId ? String(coupon.categoryId) : null
  const eligibleSubtotal = roundMoney(
    lines.filter((l) => (types.length === 0 || types.includes(l.productType)) && (!categoryId || l.categoryIds.includes(categoryId))).reduce((s, l) => s + l.lineTotal, 0)
  )
  const minimum = typeof coupon.minSubtotal === 'number' && coupon.minSubtotal > 0 ? coupon.minSubtotal : 0
  const shortfall = roundMoney(Math.max(0, minimum - eligibleSubtotal))
  if (eligibleSubtotal <= 0) return { eligible: false, reason: 'no_eligible_items', eligibleSubtotal: 0, discount: 0, shortfall }
  if (shortfall > 0) return { eligible: false, reason: 'below_minimum', eligibleSubtotal, discount: 0, shortfall }
  let discount = coupon.discountType === 'percentage' ? (eligibleSubtotal * coupon.value) / 100 : coupon.value
  if (coupon.discountType === 'percentage' && coupon.maxDiscount) discount = Math.min(discount, coupon.maxDiscount)
  return { eligible: true, reason: null, eligibleSubtotal, discount: roundMoney(Math.min(discount, eligibleSubtotal)), shortfall: 0 }
}

/* ───────────── Redemption records ───────────── */

let indexesReady: Promise<unknown> | null = null
/**
 * The one-use-per-customer rule relies on the unique index of CouponRedemption.
 * It is created here if missing (production starts without autoIndex), once per process.
 */
function ensureRedemptionIndexes(): Promise<unknown> {
  indexesReady ??= CouponRedemption.createIndexes().catch((err: unknown) => {
    indexesReady = null
    throw err
  })
  return indexesReady
}

/** Unpaid orders keep their coupon for COUPON_HOLD_MINUTES; after that the coupon is free again. */
async function releaseStaleReservations(filter: Record<string, unknown> = {}): Promise<void> {
  const now = new Date()
  await CouponRedemption.updateMany(
    { ...filter, status: 'reserved', reservedAt: { $lt: new Date(now.getTime() - HOLD_MS) } },
    { $set: { status: 'released', holdsCoupon: false, releasedAt: now, releaseReason: 'payment_timeout' } }
  )
}

/** The customer's reserved / redeemed coupon IDs. */
async function heldCoupons(userId: Types.ObjectId): Promise<Map<string, CouponRedemptionDoc['status']>> {
  await releaseStaleReservations({ userId })
  const held = await CouponRedemption.find({ userId, holdsCoupon: true }, { couponId: 1, status: 1 }).lean<{ couponId: Types.ObjectId; status: CouponRedemptionDoc['status'] }[]>()
  return new Map(held.map((h) => [String(h.couponId), h.status]))
}

const fullyUsed = (c: LeanCoupon) => Boolean(c.usageLimit && c.usedCount >= c.usageLimit)

/* ───────────── Finding a coupon (dropdown ID or typed code) ───────────── */

const couponError = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(status, code, message, { field: 'couponId', ...details })

/** Customer-facing messages (the storefront shows its own translations of each error code). */
export const COUPON_MESSAGES = {
  notFound: 'Invalid coupon code. Please check and try again.',
  unavailable: 'This coupon is no longer available.',
  belowMinimum: 'Your order does not meet the minimum amount required for this coupon.',
  noEligibleItems: 'This coupon does not apply to the products in your cart.',
  alreadyUsed: 'You have already used this coupon.',
  pendingOrder: 'This coupon is already applied to an order awaiting payment.',
  signIn: 'Sign in to use a coupon.',
} as const

const normalizeCode = (code: string) => code.trim().toUpperCase()

/**
 * The coupon a customer typed, if it can be used today: an active promotion
 * with this code, or an older code-only coupon (no name or image; applies to
 * every product). `missing` = no coupon has this code; `unavailable` = it is
 * switched off, outside its dates, fully used, or its category is hidden.
 */
async function couponByCode(code: string, promotions?: ActivePromotion[]): Promise<{ ok: true; entry: CheckoutCoupon } | { ok: false; reason: 'missing' | 'unavailable' }> {
  const stored = await Coupon.findOne({ code: normalizeCode(code) }).lean<LeanCoupon>()
  if (!stored) return { ok: false, reason: 'missing' }
  const id = String(stored._id)
  const promotion = (promotions ?? (await loadActivePromotions())).find((p) => p.view.id === id)
  if (promotion) return fullyUsed(promotion.coupon) ? { ok: false, reason: 'unavailable' } : { ok: true, entry: promotion }
  const isPromotion = Boolean(stored.name || typesOf(stored).length || stored.image)
  const now = Date.now()
  const inWindow = (!stored.startsAt || stored.startsAt.getTime() <= now) && (!stored.endsAt || stored.endsAt.getTime() > now)
  if (isPromotion || !stored.isActive || !inWindow || fullyUsed(stored)) return { ok: false, reason: 'unavailable' }
  if (stored.categoryId) {
    const category = await Category.findById(stored.categoryId).select('isActive').lean<{ isActive: boolean }>()
    if (!category?.isActive) return { ok: false, reason: 'unavailable' }
  }
  const label = stored.code ?? id
  return {
    ok: true,
    entry: {
      coupon: stored,
      view: {
        id,
        name: { en: label, ar: label },
        productTypes: [...PRODUCT_TYPES],
        category: null,
        discountType: stored.discountType,
        value: stored.value,
        minSubtotal: typeof stored.minSubtotal === 'number' && stored.minSubtotal > 0 ? stored.minSubtotal : null,
        code: stored.code ?? null,
        image: null,
      },
    },
  }
}

/** Status of a coupon for this customer and cart (one rule for the list, Apply and the order). */
function statusFor(coupon: LeanCoupon, reason: CouponEvaluation['reason'], holding: CouponRedemptionDoc['status'] | undefined, customer: UserDocument | null): CouponOptionStatus {
  if (fullyUsed(coupon)) return 'fully_used'
  if (holding === 'reserved') return 'pending_order'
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
  const [promotions, priced, held] = await Promise.all([
    loadActivePromotions(),
    priceOrderItems(input.items, { strict: false }),
    customer ? heldCoupons(customer._id) : Promise.resolve(new Map<string, CouponRedemptionDoc['status']>()),
  ])
  const lines = linesFor(priced.items, priced.categoryIds)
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
  const typed = await couponByCode(input.code)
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
  const { reason, ...evaluation } = evaluateCoupon(coupon, linesFor(priced.items, priced.categoryIds))
  const status = statusFor(coupon, reason, holding, customer)
  if (status === 'pending_order') throw couponError(409, 'COUPON_PENDING_ORDER', COUPON_MESSAGES.pendingOrder, { field: 'couponCode' })
  if (status === 'below_minimum') {
    throw couponError(422, 'COUPON_NOT_ELIGIBLE', COUPON_MESSAGES.belowMinimum, { field: 'couponCode', reason, shortfall: evaluation.shortfall, eligibleSubtotal: evaluation.eligibleSubtotal })
  }
  if (status === 'no_eligible_items') throw couponError(422, 'COUPON_NOT_ELIGIBLE', COUPON_MESSAGES.noEligibleItems, { field: 'couponCode', reason, shortfall: 0, eligibleSubtotal: 0 })
  if (status !== 'available') throw couponError(422, 'COUPON_UNAVAILABLE', COUPON_MESSAGES.unavailable, { field: 'couponCode' })
  const listed = (await loadActivePromotions()).some((p) => p.view.id === view.id)
  return { ...view, ...evaluation, status, ...(listed ? {} : { viaCode: true as const }) }
}

function linesFor(items: readonly OrderItemDoc[], categoryIds: readonly string[][]): LineForCoupon[] {
  return items.map((item, i) => ({ productType: item.productType, categoryIds: categoryIds[i] ?? [], lineTotal: item.lineTotal }))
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
 * coupon, the order and the coupon's reservation are written together.
 */
export async function placeCheckoutOrder(input: CreateOrderRequest, customer: UserDocument | null): Promise<PlacedCheckoutOrder> {
  const { items, categoryIds } = await priceOrderItems(input.items)
  const subtotal = roundMoney(items.reduce((s, i) => s + i.lineTotal, 0))
  const units = items.reduce((s, i) => s + i.quantity, 0)
  const shippingFee = await shippingInBase(input.shippingAddress.countryCode, units)

  let applied: { promotion: CheckoutCoupon; amount: number } | null = null
  if (input.couponId || input.couponCode) {
    if (!customer) throw couponError(401, 'COUPON_SIGN_IN_REQUIRED', COUPON_MESSAGES.signIn)
    await ensureRedemptionIndexes()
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
    const evaluation = evaluateCoupon(promotion.coupon, linesFor(items, categoryIds))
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
  const orderNumber = await nextOrderNumber()
  const now = new Date()
  const couponName = applied ? { en: applied.promotion.view.name.en, ar: applied.promotion.view.name.ar } : null

  const write = async (session: ClientSession | null) => {
    if (applied && customer) {
      // The unique index (coupon, customer) makes this the single atomic claim of the coupon.
      await CouponRedemption.create(
        [{ couponId: applied.promotion.coupon._id, userId: customer._id, orderId, orderNumber, discountAmount: applied.amount, status: 'reserved', holdsCoupon: true, reservedAt: now }],
        { session }
      )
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
              ? { couponId: applied.promotion.coupon._id, couponName: couponName ?? undefined, ...(applied.promotion.coupon.code ? { couponCode: applied.promotion.coupon.code } : {}) }
              : {}),
          },
          shippingFee,
          total,
          currency: BASE_CURRENCY,
          ...(input.displayCurrency ? { displayCurrency: input.displayCurrency } : {}),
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
    if (applied) await CouponRedemption.deleteOne({ orderId, status: 'reserved' }).catch(() => undefined)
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
