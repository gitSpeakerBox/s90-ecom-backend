import { Router, type RequestHandler } from 'express'
import { authOf, type AuthMiddleware } from '../middleware/auth.js'
import { addCartItem, clearCart, getCart, updateCartItem } from '../services/cart.service.js'
import { addCartItemSchema, updateCartItemSchema } from '../validation/cart.schemas.js'

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  next()
}

/**
 * /api/cart — the signed-in customer's own cart, saved in MongoDB so it is the
 * same on every browser and device. Requires a storefront session (blocked
 * accounts are refused) and a CSRF token for changes; the owner is always the
 * session's user. Each change answers with the whole cart.
 */
export function createCartRouter(auth: AuthMiddleware): Router {
  const router = Router()
  router.use(noStore, auth.requireSession('customer'), auth.requireCsrf)

  router.get('/', async (req, res) => {
    res.json({ data: await getCart(authOf(req).user._id) })
  })

  router.post('/items', async (req, res) => {
    res.json({ data: await addCartItem(authOf(req).user._id, addCartItemSchema.parse(req.body)) })
  })

  router.patch('/items', async (req, res) => {
    res.json({ data: await updateCartItem(authOf(req).user._id, updateCartItemSchema.parse(req.body)) })
  })

  router.delete('/', async (req, res) => {
    res.json({ data: await clearCart(authOf(req).user._id) })
  })

  return router
}
