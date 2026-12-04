import { Router, type RequestHandler } from 'express'
import { authOf, type AuthMiddleware } from '../middleware/auth.js'
import { getCustomerOrder, listCustomerOrders } from '../services/account.service.js'
import { accountOrderListQuerySchema } from '../validation/account.schemas.js'

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  next()
}

/**
 * /api/account — the signed-in customer's own data. Every route requires a
 * storefront session (blocked accounts are refused and signed out) and reads
 * the user (ID and email) from that session only.
 */
export function createAccountRouter(auth: AuthMiddleware): Router {
  const router = Router()
  router.use(noStore, auth.requireSession('customer'), auth.requireCsrf)

  router.get('/orders', async (req, res) => {
    const { page, limit } = accountOrderListQuerySchema.parse(req.query)
    res.json(await listCustomerOrders(authOf(req).user, page, limit))
  })

  router.get('/orders/:orderNumber', async (req, res) => {
    const orderNumber = typeof req.params.orderNumber === 'string' ? req.params.orderNumber : ''
    res.json({ data: await getCustomerOrder(authOf(req).user, orderNumber) })
  })

  return router
}
