import { randomBytes } from 'node:crypto'
import { Types } from 'mongoose'
import { runInTransaction } from '../db/transaction.js'
import { Badge } from '../models/badge.model.js'
import { Coupon } from '../models/coupon.model.js'
import { nextOrderNumber } from '../models/counter.model.js'
import { Order } from '../models/order.model.js'
import { Payment } from '../models/payment.model.js'
import { Product } from '../models/product.model.js'
import { User } from '../models/user.model.js'
import type { CouponDoc, OrderDoc, OrderItemDoc, ProductDoc } from '../types/documents.js'
import type { CreateManualOrderRequest, OrderLineInput, UpdateOrderPaymentRequest, UpdateOrderStatusRequest } from '../types/dto/requests.js'
import { BASE_CURRENCY, ORDER_NUMBER_PATTERN, PAYMENT_LINK_TTL_DAYS, type JerseyAddOn } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { roundMoney } from '../utils/money.js'
import { redeemOrderCoupon, releaseOrderCoupon } from './couponRedemption.service.js'
import { priceCartLine, type LeanBadge } from './pricing.service.js'
import { getSetting } from './setting.service.js'
import { FREE_SHIPPING_MIN_QUANTITY } from '../validation/setting.schemas.js'

/**
 * Orders created in Admin › Orders › Manual Order, and their payment links.
 *
 * The request carries only WHAT was chosen (product, size, quantity, jersey
 * version, Shorts / Track, badges, coupon code). Every price — product,
 * Authentic, Shorts, Track, badges, shipping and discount — is read from
 * MongoDB here, so the browser cannot change an amount.
 *
 * Payment link: there is no payment gateway integrated yet (see Payment
 * model). Choosing "Link Payment" generates a unique link to the store's
 * payment page and records a pending Payment for the order. The order stays
 * `paymentStatus: 'pending'` — it is marked paid only by a verified payment
 * confirmation, never by generating or opening a link.
 */

type LeanProduct = ProductDoc & { _id: Types.ObjectId }
export type LeanOrder = OrderDoc & { _id: Types.ObjectId }

/** Admin view of an order: the stored order with string IDs (the link token stays server-side). */
export type AdminOrderResponse = Omit<OrderDoc, 'userId' | 'items' | 'paymentLink' | 'statusHistory' | 'createdAt' | 'updatedAt'> & {
  id: string
  userId: string | null
  createdAt: string
  updatedAt: string
  items: (Omit<OrderItemDoc, 'productId' | 'badges'> & { productId: string; badges: (Omit<OrderItemDoc['badges'][number], 'badgeId'> & { badgeId: string })[] })[]
  statusHistory: { status: OrderDoc['status']; changedAt: string; note?: string }[]
  paymentLink: { url: string; status: string; createdAt: string; expiresAt: string } | null
}

export function toAdminOrder(order: LeanOrder): AdminOrderResponse {
  const { _id, paymentLink, statusHistory, ...rest } = order
  const json = JSON.parse(JSON.stringify(rest)) as Omit<AdminOrderResponse, 'id' | 'paymentLink' | 'statusHistory'>
  return {
    ...json,
    id: String(_id),
    userId: order.userId ? String(order.userId) : null,
    statusHistory: statusHistory.map((h) => ({ status: h.status, changedAt: h.changedAt.toISOString(), ...(h.note ? { note: h.note } : {}) })),
    paymentLink: paymentLink
      ? { url: paymentLink.url, status: effectiveLinkStatus(paymentLink), createdAt: paymentLink.createdAt.toISOString(), expiresAt: paymentLink.expiresAt.toISOString() }
      : null,
  }
}

/** An active link past its expiry date reads as expired. */
function effectiveLinkStatus(link: NonNullable<OrderDoc['paymentLink']>): string {
  return link.status === 'active' && link.expiresAt.getTime() <= Date.now() ? 'expired' : link.status
}

/* ───────────── Pricing helpers ───────────── */

/**
 * Shipping for the delivery country from the saved Admin › Settings › Shipping
 * & Delivery charges — the same rule as the checkout quote (shippingFor) — in QAR.
 */
export async function shippingInBase(countryCode: string, totalQuantity: number): Promise<number> {
  const { value } = await getSetting('shipping')
  const rate = value?.rates.find((r) => r.countryCode === countryCode && r.isActive)
  if (!rate) throw new AppError(422, 'SHIPPING_UNAVAILABLE', 'Shipping to this country is not available. Enable it in Settings › Shipping & Delivery.')
  const minQuantity = value?.freeShippingMinQuantity ?? FREE_SHIPPING_MIN_QUANTITY
  if (totalQuantity >= minQuantity) return 0
  // exchangeRate = units of the country's currency per 1 QAR.
  return roundMoney(rate.currency === BASE_CURRENCY ? rate.fee : rate.fee / rate.exchangeRate)
}

/** Validates a coupon against the Coupon collection and returns its discount (QAR) on `subtotal`. */
async function couponDiscount(code: string, subtotal: number, email: string): Promise<{ coupon: CouponDoc & { _id: Types.ObjectId }; amount: number }> {
  const invalid = (message: string) => new AppError(422, 'COUPON_INVALID', message, { field: 'couponCode' })
  const coupon = await Coupon.findOne({ code }).lean<CouponDoc & { _id: Types.ObjectId }>()
  const now = Date.now()
  if (!coupon || !coupon.isActive) throw invalid('This coupon code doesn’t exist.')
  if ((coupon.startsAt && coupon.startsAt.getTime() > now) || (coupon.endsAt && coupon.endsAt.getTime() <= now)) throw invalid('This coupon is not valid today.')
  if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) throw invalid('This coupon has been fully used.')
  if (coupon.minSubtotal && subtotal < coupon.minSubtotal) throw invalid(`This coupon needs a subtotal of at least QAR ${coupon.minSubtotal.toFixed(2)}.`)
  if (coupon.perCustomerLimit) {
    const used = await Order.countDocuments({ 'contact.email': email, 'discount.couponCode': code, status: { $ne: 'cancelled' } })
    if (used >= coupon.perCustomerLimit) throw invalid('This customer has already used this coupon.')
  }
  let amount = coupon.discountType === 'percentage' ? (subtotal * coupon.value) / 100 : coupon.value
  if (coupon.discountType === 'percentage' && coupon.maxDiscount) amount = Math.min(amount, coupon.maxDiscount)
  return { coupon, amount: roundMoney(Math.min(amount, subtotal)) }
}

/* ───────────── Payment link ───────────── */

function newPaymentLink(baseUrl: string, now: Date): NonNullable<OrderDoc['paymentLink']> {
  const token = randomBytes(24).toString('base64url') // 32 URL-safe characters, 192 bits
  return {
    token,
    url: `${baseUrl.replace(/\/+$/, '')}/pay/${token}`,
    status: 'active',
    createdAt: now,
    expiresAt: new Date(now.getTime() + PAYMENT_LINK_TTL_DAYS * 24 * 60 * 60 * 1000),
  }
}

/* ───────────── Order lines ───────────── */

type OrderLine = OrderLineInput & { addOns?: JerseyAddOn[] }

export interface PricedOrderItems {
  items: OrderItemDoc[]
  /** Category IDs of each item's product (same order as `items`), for coupon eligibility. */
  categoryIds: string[][]
}

/**
 * Prices order lines from MongoDB (products, options and badges) into order
 * item snapshots. `strict` (orders): any unavailable choice rejects the whole
 * order. Otherwise (checkout coupon list) unavailable lines are left out.
 */
export async function priceOrderItems(lines: readonly OrderLine[], { strict = true }: { strict?: boolean } = {}): Promise<PricedOrderItems> {
  const productIds = [...new Set(lines.map((i) => i.productId))].map((id) => new Types.ObjectId(id))
  const badgeIds = [...new Set(lines.flatMap((i) => i.badgeIds ?? []))].map((id) => new Types.ObjectId(id))
  const [products, badges] = await Promise.all([
    Product.find({ _id: { $in: productIds } }).lean<LeanProduct[]>(),
    badgeIds.length ? Badge.find({ _id: { $in: badgeIds } }).lean<LeanBadge[]>() : Promise.resolve([] as LeanBadge[]),
  ])
  const productsById = new Map(products.map((p) => [String(p._id), p]))
  const badgesById = new Map(badges.map((b) => [String(b._id), b]))

  const result: PricedOrderItems = { items: [], categoryIds: [] }
  lines.forEach((line, index) => {
    const product = productsById.get(line.productId) ?? null
    const quote = priceCartLine(product, { ...line, badgeIds: line.badgeIds ?? [] }, badgesById)
    if (!quote.ok) {
      if (strict) throw new AppError(422, quote.code, `Product ${index + 1}: ${quote.message}`, { index, code: quote.code })
      return
    }
    const p = product as LeanProduct
    const variant = p.variants.find((v) => v.size === quote.size)
    result.items.push({
      productId: p._id,
      productType: p.type,
      sku: p.sku,
      ...(variant?.sku ? { variantSku: variant.sku } : {}),
      name: { en: p.name.en, ar: p.name.ar },
      ...(p.images?.[0]?.url ? { image: p.images[0].url } : {}),
      size: quote.size,
      quantity: quote.quantity,
      unitPrice: quote.unitPrice,
      options: quote.options,
      badges: quote.badges.map((b) => ({ badgeId: new Types.ObjectId(b.id), type: b.type, name: b.name, price: b.price })),
      lineTotal: quote.lineTotal,
    })
    result.categoryIds.push((p.categoryIds ?? []).map(String))
  })
  return result
}

/* ───────────── Manual order ───────────── */

export interface ManualOrderOptions {
  /** Admin who placed the order (recorded in the status history). */
  adminId: Types.ObjectId
  /** Storefront origin the payment link points to. */
  paymentLinkBaseUrl: string
}

export async function createManualOrder(input: CreateManualOrderRequest, options: ManualOrderOptions): Promise<AdminOrderResponse> {
  const { items } = await priceOrderItems(input.items)

  const subtotal = roundMoney(items.reduce((s, i) => s + i.lineTotal, 0))
  const units = items.reduce((s, i) => s + i.quantity, 0)
  const countryCode = input.shippingAddress.countryCode
  const shippingFee = await shippingInBase(countryCode, units)
  const email = input.contact.email
  const discount = input.couponCode ? await couponDiscount(input.couponCode, subtotal, email) : null

  // A manual order for a registered customer appears in their account.
  const customer = await User.findOne({ email, roles: 'customer' }, { _id: 1 }).lean<{ _id: Types.ObjectId }>()
  const now = new Date()
  const paymentLink = input.paymentMethod === 'payment_link' ? newPaymentLink(options.paymentLinkBaseUrl, now) : undefined
  const total = roundMoney(subtotal - (discount?.amount ?? 0) + shippingFee)

  const saved = await runInTransaction(async (session) => {
    if (discount) {
      // Counts the use atomically; fails if the last use was just taken.
      const used = await Coupon.updateOne(
        { _id: discount.coupon._id, ...(discount.coupon.usageLimit ? { usedCount: { $lt: discount.coupon.usageLimit } } : {}) },
        { $inc: { usedCount: 1 } },
        { session: session ?? undefined }
      )
      if (used.modifiedCount !== 1) throw new AppError(422, 'COUPON_INVALID', 'This coupon has been fully used.', { field: 'couponCode' })
    }
    const created = await Order.create(
      [
        {
          orderNumber: await nextOrderNumber(),
          userId: customer?._id ?? null,
          contact: { email, phone: input.shippingAddress.phone },
          items,
          subtotal,
          discount: { amount: discount?.amount ?? 0, ...(discount ? { couponCode: discount.coupon.code } : {}) },
          shippingFee,
          total,
          currency: BASE_CURRENCY,
          status: 'processing',
          statusHistory: [{ status: 'processing', changedAt: now, changedBy: options.adminId, note: 'Manual order created in Admin' }],
          // Never "paid" on creation: payment is confirmed separately (on delivery, or by the payment provider).
          paymentStatus: 'pending',
          paymentMethod: input.paymentMethod,
          shippingAddress: input.shippingAddress,
          source: 'admin_manual',
          ...(input.notes ? { notes: input.notes } : {}),
          ...(paymentLink ? { paymentLink } : {}),
        },
      ],
      { session }
    )
    const order = created[0]
    if (!order) throw new Error('The order was not created')
    if (paymentLink) {
      // The pending payment attempt the provider confirmation will complete.
      await Payment.create(
        [{ orderId: order._id, provider: 'payment_link', providerReference: paymentLink.token, method: 'payment_link', amount: total, currency: BASE_CURRENCY, status: 'pending' }],
        { session }
      )
    }
    return order
  })
  return toAdminOrder(saved.toObject() as unknown as LeanOrder)
}

/* ───────────── Admin list / detail ───────────── */

export async function listAdminOrders(limit = 500): Promise<AdminOrderResponse[]> {
  const orders = await Order.find().sort({ createdAt: -1 }).limit(limit).lean<LeanOrder[]>()
  return orders.map(toAdminOrder)
}

export async function getAdminOrder(orderNumber: string): Promise<AdminOrderResponse> {
  const normalized = orderNumber.trim().toUpperCase()
  const order = ORDER_NUMBER_PATTERN.test(normalized) ? await Order.findOne({ orderNumber: normalized }).lean<LeanOrder>() : null
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.')
  return toAdminOrder(order)
}

/**
 * Admin › Orders › Update status. Saved in MongoDB with a status-history entry,
 * so the customer's order pages show it. The order model's rules still apply
 * (e.g. an online payment must be confirmed before an order is delivered).
 */
export async function updateAdminOrderStatus(orderNumber: string, input: UpdateOrderStatusRequest, adminId: Types.ObjectId): Promise<AdminOrderResponse> {
  const normalized = orderNumber.trim().toUpperCase()
  const order = ORDER_NUMBER_PATTERN.test(normalized) ? await Order.findOne({ orderNumber: normalized }) : null
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.')
  if (order.status === input.status) return toAdminOrder(order.toObject() as unknown as LeanOrder)
  if (order.status === 'cancelled') throw new AppError(409, 'ORDER_CANCELLED', 'A cancelled order cannot change status.')
  order.status = input.status
  order.statusHistory.push({ status: input.status, changedAt: new Date(), changedBy: adminId, ...(input.note ? { note: input.note } : {}) })
  await order.save()
  // A cancelled order does not use up its coupon.
  if (input.status === 'cancelled') await releaseOrderCoupon(order._id, 'order_cancelled')
  return toAdminOrder(order.toObject() as unknown as LeanOrder)
}

/**
 * Admin › Orders › payment outcome of a pending payment: "paid" (payment
 * received) redeems the order's coupon for its customer; "failed" /
 * "cancelled" release it. This is the payment confirmation step until a
 * payment provider is integrated — its verified confirmation will call the
 * same coupon functions.
 */
export async function updateAdminOrderPayment(orderNumber: string, input: UpdateOrderPaymentRequest, _adminId: Types.ObjectId): Promise<AdminOrderResponse> {
  const normalized = orderNumber.trim().toUpperCase()
  const order = ORDER_NUMBER_PATTERN.test(normalized) ? await Order.findOne({ orderNumber: normalized }) : null
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.')
  if (order.paymentStatus === input.paymentStatus) return toAdminOrder(order.toObject() as unknown as LeanOrder)
  if (order.paymentStatus !== 'pending') throw new AppError(409, 'PAYMENT_ALREADY_SETTLED', `This order's payment is already ${order.paymentStatus}.`)
  if (order.status === 'cancelled') throw new AppError(409, 'ORDER_CANCELLED', 'A cancelled order cannot change its payment.')
  // Only a pending payment changes (atomic: two confirmations cannot both apply).
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, paymentStatus: 'pending', status: { $ne: 'cancelled' } },
    {
      $set: {
        paymentStatus: input.paymentStatus,
        ...(order.paymentLink ? { 'paymentLink.status': input.paymentStatus === 'paid' ? 'paid' : 'cancelled' } : {}),
      },
    },
    { returnDocument: 'after', runValidators: true }
  ).lean<LeanOrder>()
  if (!updated) throw new AppError(409, 'PAYMENT_ALREADY_SETTLED', "This order's payment was just updated. Reload and try again.")
  if (input.paymentStatus === 'paid') await redeemOrderCoupon(updated._id)
  else await releaseOrderCoupon(updated._id, input.paymentStatus === 'failed' ? 'payment_failed' : 'payment_cancelled')
  return toAdminOrder(updated)
}

/* ───────────── Public payment page ───────────── */

/**
 * What the customer's payment page shows for a link: the order number, items
 * and amount — no address, email or phone. Unknown tokens answer 404.
 */
export async function paymentLinkSummary(token: string) {
  const order = /^[A-Za-z0-9_-]{32,64}$/.test(token) ? await Order.findOne({ 'paymentLink.token': token }).lean<LeanOrder>() : null
  if (!order?.paymentLink) throw new AppError(404, 'PAYMENT_LINK_NOT_FOUND', 'This payment link is not valid.')
  return {
    orderNumber: order.orderNumber,
    customerName: order.shippingAddress.fullName.split(/\s+/)[0],
    items: order.items.map((i) => ({ name: i.name, size: i.size, quantity: i.quantity, lineTotal: i.lineTotal, options: i.options.map((o) => o.label), badges: i.badges.map((b) => b.name) })),
    subtotal: order.subtotal,
    discount: order.discount.amount,
    shippingFee: order.shippingFee,
    total: order.total,
    currency: order.currency,
    paymentStatus: order.paymentStatus,
    linkStatus: effectiveLinkStatus(order.paymentLink),
    expiresAt: order.paymentLink.expiresAt.toISOString(),
  }
}
