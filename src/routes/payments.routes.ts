import { Router } from 'express'
import type { StorefrontRateLimiters } from '../middleware/rateLimit.js'
import { paymentLinkSummary } from '../services/order.service.js'

/**
 * /api/payments — public payment-link page data. A link reveals only its own
 * order's number, items and amount (no address, email or phone).
 */
export function createPaymentsRouter(limiters: Pick<StorefrontRateLimiters, 'paymentLink'>): Router {
  const router = Router()
  router.get('/links/:token', limiters.paymentLink, async (req, res) => {
    const token = typeof req.params.token === 'string' ? req.params.token : ''
    res.set('Cache-Control', 'no-store').json({ data: await paymentLinkSummary(token) })
  })
  return router
}
