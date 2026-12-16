import type { Types } from 'mongoose'
import { Order } from '../models/order.model.js'
import type { OrderDoc } from '../types/documents.js'
import type { PaginatedResponse } from '../types/dto/responses.js'
import { BASE_CURRENCY, ORDER_NUMBER_PATTERN } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { sizedImageUrl } from '../utils/imageUrl.js'

/**
 * Customer-owned data. Every query is scoped to the signed-in user taken from
 * the server-side session — never to an ID or email sent by the browser — so
 * one customer can never read another customer's orders.
 *
 * A customer's orders are the orders linked to their account (`userId`). Only
 * when the account's email address is VERIFIED (e.g. by Google) do the
 * not-yet-linked orders placed for that address (`userId: null`, guest
 * checkouts, Admin Manual Orders) count as theirs too. An unverified address
 * never reveals guest orders: anyone can type any email at sign-up. Orders
 * linked to a different account are never matched by email.
 */

/** The signed-in customer, as the session gives it. */
export interface OrderOwner {
  _id: Types.ObjectId
  email?: string | null
  /** Set when the email address was verified; guest orders match by email only then. */
  emailVerifiedAt?: Date | null
}

/** The owner's email, only when it is verified (lower-cased like the stored order emails). */
function verifiedEmailOf(owner: OrderOwner): string | null {
  const email = owner.email?.trim().toLowerCase()
  return email && owner.emailVerifiedAt ? email : null
}

/**
 * Orders belonging to this customer (see above). `$type` repeats the partial
 * filter of the `customer_orders` index so MongoDB can use it (without it the
 * query planner falls back to a collection scan).
 */
function customerOrderFilter(owner: OrderOwner) {
  const byAccount = { userId: { $eq: owner._id, $type: 'objectId' as const } }
  const email = verifiedEmailOf(owner)
  return email ? { $or: [byAccount, { userId: null, 'contact.email': email }] } : byAccount
}

/**
 * Links the not-yet-linked orders placed for this customer's VERIFIED email to
 * their account, so they stay theirs. Only orders with no account are touched;
 * returns how many were linked (0 when the email is not verified).
 */
export async function claimOrdersByEmail(owner: OrderOwner): Promise<number> {
  const email = verifiedEmailOf(owner)
  if (!email) return 0
  const res = await Order.updateMany({ userId: null, 'contact.email': email }, { $set: { userId: owner._id } })
  return res.modifiedCount
}

/** What a customer sees of their own order (internal notes and staff IDs removed). */
export type CustomerOrderResponse = Omit<OrderDoc, 'notes' | 'statusHistory' | 'userId' | 'createdAt' | 'updatedAt' | 'items' | 'paymentLink'> & {
  /** The order's payment link, when it is paid by link (the customer's own order). */
  paymentLink?: { url: string; status: string; expiresAt: string }
  id: string
  items: (Omit<OrderDoc['items'][number], 'productId' | 'badges'> & {
    productId: string
    badges: (Omit<OrderDoc['items'][number]['badges'][number], 'badgeId'> & { badgeId: string })[]
  })[]
  statusHistory: { status: OrderDoc['status']; changedAt: string }[]
  createdAt: string
  updatedAt: string
}

type LeanOrder = OrderDoc & { _id: Types.ObjectId }

function toCustomerOrder(order: LeanOrder): CustomerOrderResponse {
  const { _id, notes, userId, statusHistory, paymentLink, ...rest } = order
  void notes
  void userId
  const json = JSON.parse(JSON.stringify(rest)) as Omit<CustomerOrderResponse, 'id' | 'statusHistory'>
  // Order line pictures at thumbnail size (the stored URL is unchanged).
  for (const item of json.items) if (item.image) item.image = sizedImageUrl(item.image, 'thumb')
  // Qatar orders are shown in QAR only (older orders may hold the browser's currency choice).
  if (order.shippingAddress?.countryCode === 'QA') Object.assign(json, { displayCurrency: BASE_CURRENCY, exchangeRate: 1 })
  return {
    id: String(_id),
    ...json,
    statusHistory: statusHistory.map((s) => ({ status: s.status, changedAt: s.changedAt.toISOString() })),
    ...(paymentLink
      ? {
          paymentLink: {
            url: paymentLink.url,
            status: paymentLink.status === 'active' && paymentLink.expiresAt.getTime() <= Date.now() ? 'expired' : paymentLink.status,
            expiresAt: paymentLink.expiresAt.toISOString(),
          },
        }
      : {}),
  }
}

export async function listCustomerOrders(owner: OrderOwner, page: number, limit: number): Promise<PaginatedResponse<CustomerOrderResponse>> {
  const filter = customerOrderFilter(owner)
  const [orders, total] = await Promise.all([
    Order.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<LeanOrder[]>(),
    Order.countDocuments(filter),
  ])
  return { data: orders.map(toCustomerOrder), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } }
}

/** One of the customer's own orders. Another customer's order answers 404, exactly like a missing one. */
export async function getCustomerOrder(owner: OrderOwner, orderNumber: string): Promise<CustomerOrderResponse> {
  const normalized = orderNumber.trim().toUpperCase()
  const order = ORDER_NUMBER_PATTERN.test(normalized) ? await Order.findOne({ orderNumber: normalized, ...customerOrderFilter(owner) }).lean<LeanOrder>() : null
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.')
  return toCustomerOrder(order)
}
