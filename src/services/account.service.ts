import type { Types } from 'mongoose'
import { Order } from '../models/order.model.js'
import type { OrderDoc } from '../types/documents.js'
import type { PaginatedResponse } from '../types/dto/responses.js'
import { ORDER_NUMBER_PATTERN } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'

/**
 * Customer-owned data. Every query is scoped to the signed-in user's ID taken
 * from the server-side session — never to an ID sent by the browser — so one
 * customer can never read another customer's orders.
 */

/** What a customer sees of their own order (internal notes and staff IDs removed). */
export type CustomerOrderResponse = Omit<OrderDoc, 'notes' | 'statusHistory' | 'userId' | 'createdAt' | 'updatedAt' | 'items'> & {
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
  const { _id, notes, userId, statusHistory, ...rest } = order
  void notes
  void userId
  const json = JSON.parse(JSON.stringify(rest)) as Omit<CustomerOrderResponse, 'id' | 'statusHistory'>
  return {
    id: String(_id),
    ...json,
    statusHistory: statusHistory.map((s) => ({ status: s.status, changedAt: s.changedAt.toISOString() })),
  }
}

export async function listCustomerOrders(userId: Types.ObjectId, page: number, limit: number): Promise<PaginatedResponse<CustomerOrderResponse>> {
  const filter = { userId }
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
export async function getCustomerOrder(userId: Types.ObjectId, orderNumber: string): Promise<CustomerOrderResponse> {
  const normalized = orderNumber.trim().toUpperCase()
  const order = ORDER_NUMBER_PATTERN.test(normalized) ? await Order.findOne({ orderNumber: normalized, userId }).lean<LeanOrder>() : null
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.')
  return toCustomerOrder(order)
}
