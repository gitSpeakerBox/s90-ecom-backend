import { randomBytes } from 'node:crypto'
import { Types } from 'mongoose'
import { runInTransaction, usesTransactions } from '../db/transaction.js'
import { Badge } from '../models/badge.model.js'
import { CouponRedemption } from '../models/couponRedemption.model.js'
import { nextOrderNumber } from '../models/counter.model.js'
import { Order } from '../models/order.model.js'
import { Payment } from '../models/payment.model.js'
import { Product } from '../models/product.model.js'
import { User } from '../models/user.model.js'
import type { OrderDoc, OrderItemDoc, ProductDoc } from '../types/documents.js'
import type { CreateManualOrderRequest, OrderLineInput, UpdateOrderPaymentRequest, UpdateOrderStatusRequest } from '../types/dto/requests.js'
import { BASE_CURRENCY, ORDER_NUMBER_PATTERN, PAYMENT_LINK_TTL_DAYS, type JerseyAddOn } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { roundMoney } from '../utils/money.js'
import { isDuplicateKeyError } from '../utils/mongoErrors.js'
import { couponByCode, couponLines, evaluateCoupon, type ActivePromotion } from './coupon.service.js'
import { redeemOrderCoupon, releaseOrderCoupon, reserveCouponUse, unreserveCouponUse } from './couponRedemption.service.js'
import { priceCartLine, type LeanBadge } from './pricing.service.js'
import { shippingForOrder } from './setting.service.js'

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

const couponInvalid = (message: string) => new AppError(422, 'COUPON_INVALID', message, { field: 'couponCode' })

/**
 * The coupon typed in Admin › Manual Order, checked with the storefront's rules
 * (coupon.service): active and in its dates, uses left (paid + reserved), the
 * coupon's product types / category, and its minimum on the eligible lines.
 * The discount applies to the eligible lines only. Errors keep the manual
 * order form's code (COUPON_INVALID, field couponCode).
 */
async function manualOrderCoupon(code: string, items: readonly OrderItemDoc[], categoryIds: readonly string[][]): Promise<{ promotion: ActivePromotion; amount: number }> {
  const found = await couponByCode(code)
  if (!found.ok) throw couponInvalid(found.reason === 'missing' ? 'This coupon code doesn’t exist.' : 'This coupon is not available (switched off, outside its dates or fully used).')
  const evaluation = evaluateCoupon(found.entry.coupon, couponLines(items, categoryIds))
  if (evaluation.reason === 'no_eligible_items') throw couponInvalid('This coupon does not apply to the products in this order.')
  if (evaluation.reason === 'below_minimum') {
    throw couponInvalid(`The products this coupon applies to need a subtotal of at least QAR ${(found.entry.coupon.minSubtotal ?? 0).toFixed(2)}.`)
  }
  return { promotion: found.entry, amount: evaluation.discount }
}

/**
 * One use per customer (as at checkout): the customer's account holds no
 * reserved / used use of the coupon, and no other unpaid or paid order for
 * this email used it.
 */
async function assertCustomerMayUseCoupon(couponId: Types.ObjectId, couponCode: string | undefined, email: string, customerId: Types.ObjectId | null): Promise<void> {
  const [held, ordered] = await Promise.all([
    customerId ? CouponRedemption.exists({ couponId, userId: customerId, holdsCoupon: true }) : Promise.resolve(null),
    Order.exists({
      'contact.email': email,
      status: { $ne: 'cancelled' },
      $or: [
        { 'discount.couponId': couponId, 'discount.couponStatus': { $in: ['reserved', 'redeemed'] } },
        // Orders saved before coupon statuses existed.
        ...(couponCode ? [{ 'discount.couponCode': couponCode, 'discount.couponStatus': { $exists: false } }] : []),
      ],
    }),
  ])
  if (held || ordered) throw couponInvalid('This customer has already used this coupon (or has an unpaid order with it).')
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
  const { items, categoryIds } = await priceOrderItems(input.items)

  const subtotal = roundMoney(items.reduce((s, i) => s + i.lineTotal, 0))
  const units = items.reduce((s, i) => s + i.quantity, 0)
  const shipping = await shippingForOrder(input.shippingAddress.countryCode, units)
  const shippingFee = shipping.fee
  const email = input.contact.email.trim().toLowerCase()

  // A manual order appears in a registered customer's account only when they verified this email.
  const customer = await User.findOne({ email, roles: 'customer', emailVerifiedAt: { $ne: null } }, { _id: 1 }).lean<{ _id: Types.ObjectId }>()
  const coupon = input.couponCode ? await manualOrderCoupon(input.couponCode, items, categoryIds) : null
  if (coupon) await assertCustomerMayUseCoupon(coupon.promotion.coupon._id, coupon.promotion.coupon.code, email, customer?._id ?? null)

  const now = new Date()
  const paymentLink = input.paymentMethod === 'payment_link' ? newPaymentLink(options.paymentLinkBaseUrl, now) : undefined
  const discountAmount = coupon?.amount ?? 0
  const total = roundMoney(subtotal - discountAmount + shippingFee)
  const orderId = new Types.ObjectId()

  // What has been written so far (undone by hand when transactions are not available).
  const written = { useReserved: false, holdCreated: false }
  try {
    const saved = await runInTransaction(async (session) => {
      // Numbered inside the transaction (per delivery country), so only a saved order uses a number.
      const orderNumber = await nextOrderNumber(input.shippingAddress.countryCode, session)
      if (coupon) {
        // One of the coupon's uses, held until the order is paid or cancelled (atomic: fails if the last use was just taken).
        if (!(await reserveCouponUse(coupon.promotion.coupon._id, session))) throw couponInvalid('This coupon has been fully used.')
        written.useReserved = true
        if (customer) {
          await CouponRedemption.create(
            [
              {
                couponId: coupon.promotion.coupon._id,
                userId: customer._id,
                orderId,
                orderNumber,
                discountAmount: coupon.amount,
                status: 'reserved',
                holdsCoupon: true,
                reservedAt: now,
                source: 'admin_manual',
              },
            ],
            { session }
          )
          written.holdCreated = true
        }
      }
      const created = await Order.create(
        [
          {
            _id: orderId,
            orderNumber,
            userId: customer?._id ?? null,
            contact: { email, phone: input.shippingAddress.phone },
            items,
            subtotal,
            discount: {
              amount: discountAmount,
              ...(coupon
                ? {
                    couponId: coupon.promotion.coupon._id,
                    couponName: { en: coupon.promotion.view.name.en, ar: coupon.promotion.view.name.ar },
                    couponStatus: 'reserved',
                    ...(coupon.promotion.coupon.code ? { couponCode: coupon.promotion.coupon.code } : {}),
                  }
                : {}),
            },
            shippingFee,
            total,
            currency: BASE_CURRENCY,
            displayCurrency: shipping.displayCurrency,
            exchangeRate: shipping.exchangeRate,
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
  } catch (err) {
    // Without a replica set (local development) nothing is rolled back automatically.
    if (coupon && !(await usesTransactions().catch(() => false))) {
      if (written.holdCreated) await CouponRedemption.deleteOne({ orderId, status: 'reserved' }).catch(() => undefined)
      if (written.useReserved) await unreserveCouponUse(coupon.promotion.coupon._id).catch(() => undefined)
    }
    if (coupon && isDuplicateKeyError(err) && written.useReserved && !written.holdCreated) {
      throw couponInvalid('This customer has already used this coupon (or has an unpaid order with it).')
    }
    throw err
  }
}

/* ───────────── Admin list / detail ───────────── */

/** Orders shown at once when the Admin does not ask for a page (the Orders page and reports load this list). */
export const ADMIN_ORDERS_DEFAULT_LIMIT = 500

/**
 * Admin › Orders, newest first. Without `page`/`limit` the newest 500 (the
 * Orders page's list); `pagination.total` tells whether there are more.
 */
export async function listAdminOrders(page = 1, limit = ADMIN_ORDERS_DEFAULT_LIMIT): Promise<{ data: AdminOrderResponse[]; pagination: { page: number; limit: number; total: number; totalPages: number } }> {
  const [orders, total] = await Promise.all([
    Order.find()
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<LeanOrder[]>(),
    Order.estimatedDocumentCount(),
  ])
  return { data: orders.map(toAdminOrder), pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } }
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
