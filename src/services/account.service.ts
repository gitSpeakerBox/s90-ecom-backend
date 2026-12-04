import type { Types } from 'mongoose'
import { Order } from '../models/order.model.js'
import type { OrderDoc } from '../types/documents.js'
import type { PaginatedResponse } from '../types/dto/responses.js'
import { ORDER_NUMBER_PATTERN } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'

/**
 * Customer-owned data. Every query is scoped to the signed-in user taken from
 * the server-side session — never to an ID or email sent by the browser — so
 * one customer can never read another customer's orders.
 *
 * A customer's orders are the orders linked to their account (`userId`) plus
 * the not-yet-linked orders placed for their email address (`userId: null`,
 * e.g. an Admin Manual Order created before the customer registered). Orders
 * linked to a different account are never matched by email.
 */

/** The signed-in customer, as the session gives it. */
export interface OrderOwner {
  _id: Types.ObjectId
  email?: string | null
}

/** Orders belonging to this customer (see above). Emails are stored lower-cased on both sides. */
function customerOrderFilter(owner: OrderOwner) {
  const email = owner.email?.trim().toLowerCase()
  return email ? { $or: [{ userId: owner._id }, { userId: null, 'contact.email': email }] } : { userId: owner._id }
}

/**
 * Links the not-yet-linked orders placed for this customer's email to their
 * account (on registration and sign-in), so they stay theirs. Only orders with
 * no account are touched; returns how many were linked.
 */
export async function claimOrdersByEmail(owner: OrderOwner): Promise<number> {
  const email = owner.email?.trim().toLowerCase()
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
