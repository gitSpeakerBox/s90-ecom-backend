import { Router } from 'express'
import { paymentLinkSummary } from '../services/order.service.js'

/**
 * /api/payments — public payment-link page data. A link reveals only its own
 * order's number, items and amount (no address, email or phone).
 */
export function createPaymentsRouter(): Router {
  const router = Router()
  router.get('/links/:token', async (req, res) => {
    const token = typeof req.params.token === 'string' ? req.params.token : ''
    res.set('Cache-Control', 'no-store').json({ data: await paymentLinkSummary(token) })
  })
  return router
}
