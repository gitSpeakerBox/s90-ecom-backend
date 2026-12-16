import { Router } from 'express'
import { authOf, type AuthMiddleware } from '../../middleware/auth.js'
import { ADMIN_ORDERS_DEFAULT_LIMIT, createManualOrder, getAdminOrder, listAdminOrders, updateAdminOrderPayment, updateAdminOrderStatus } from '../../services/order.service.js'
import { createManualOrderSchema, updateOrderPaymentSchema, updateOrderStatusSchema } from '../../validation/order.schemas.js'
import { param } from './products.routes.js'
import { z } from 'zod'

/** Optional paging (the Orders page loads the default list without it). */
const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(ADMIN_ORDERS_DEFAULT_LIMIT).default(ADMIN_ORDERS_DEFAULT_LIMIT),
})

export interface OrderAdminDeps {
  auth: AuthMiddleware
  /** Storefront origin that payment links point to (first FRONTEND_URL). */
  paymentLinkBaseUrl: string
}

/**
 * /api/admin/orders — Admin › Orders (behind the admin session + CSRF checks).
 * Reading needs `orders:read`; creating a Manual Order and changing an order's
 * status need `orders:write`.
 * Manual orders are priced on the server from MongoDB (see order.service.ts).
 */
export function createAdminOrdersRouter({ auth, paymentLinkBaseUrl }: OrderAdminDeps): Router {
  const router = Router()
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    next()
  })

  router.get('/', auth.requirePermission('orders:read'), async (req, res) => {
    const { page, limit } = listQuerySchema.parse(req.query)
    res.set('Cache-Control', 'no-store').json(await listAdminOrders(page, limit))
  })

  router.get('/:orderNumber', auth.requirePermission('orders:read'), async (req, res) => {
    res.json({ data: await getAdminOrder(param(req, 'orderNumber')) })
  })

  router.post('/', auth.requirePermission('orders:write'), async (req, res) => {
    const input = createManualOrderSchema.parse(req.body)
    const order = await createManualOrder(input, { adminId: authOf(req).user._id, paymentLinkBaseUrl })
    res.status(201).json({ data: order })
  })

  router.patch('/:orderNumber/status', auth.requirePermission('orders:write'), async (req, res) => {
    const input = updateOrderStatusSchema.strict().parse(req.body)
    res.json({ data: await updateAdminOrderStatus(param(req, 'orderNumber'), input, authOf(req).user._id) })
  })

  // Payment outcome of a pending payment (paid / failed / cancelled); redeems or releases the order's coupon.
  router.patch('/:orderNumber/payment', auth.requirePermission('orders:write'), async (req, res) => {
    const input = updateOrderPaymentSchema.parse(req.body)
    res.json({ data: await updateAdminOrderPayment(param(req, 'orderNumber'), input, authOf(req).user._id) })
  })

  return router
}
