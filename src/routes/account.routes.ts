import { Router, type RequestHandler } from 'express'
import { authOf, type AuthMiddleware } from '../middleware/auth.js'
import type { StorefrontRateLimiters } from '../middleware/rateLimit.js'
import { getCustomerOrder, listCustomerOrders } from '../services/account.service.js'
import { changePassword, getProfile, updateProfile } from '../services/profile.service.js'
import { accountOrderListQuerySchema, changePasswordSchema, updateProfileSchema } from '../validation/account.schemas.js'

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  next()
}

/**
 * /api/account — the signed-in customer's own data. Every route requires a
 * storefront session (blocked accounts are refused and signed out) and reads
 * the user (ID and email) from that session only.
 */
export function createAccountRouter(auth: AuthMiddleware, limiters: Pick<StorefrontRateLimiters, 'passwordChange'>): Router {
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

  /** GET /api/account/profile — name, email, phone, verification and sign-in methods. */
  router.get('/profile', async (req, res) => {
    res.json({ data: await getProfile(authOf(req).user) })
  })

  /** PATCH /api/account/profile — { firstName?, lastName? ('' removes it), phone? } (the email cannot be changed). */
  router.patch('/profile', async (req, res) => {
    const input = updateProfileSchema.parse(req.body)
    res.json({ data: await updateProfile(authOf(req).user, input) })
  })

  /** POST /api/account/password — { currentPassword, newPassword } → 204; other sessions are signed out. */
  router.post('/password', limiters.passwordChange, async (req, res) => {
    const input = changePasswordSchema.parse(req.body)
    const { user, session } = authOf(req)
    await changePassword(user, session._id, input)
    res.status(204).end()
  })

  return router
}
