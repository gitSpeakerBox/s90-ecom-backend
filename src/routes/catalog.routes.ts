import { Router } from 'express'
import { listStorefrontCategories } from '../services/category.service.js'
import { quoteCart } from '../services/pricing.service.js'
import { categoryListQuerySchema } from '../validation/catalog.schemas.js'
import { quoteSchema } from '../validation/order.schemas.js'

/** GET /api/categories — active categories for menus and collection pages (`?type=jersey|shoe`, `?menu=true`). */
export function createCategoriesRouter(): Router {
  const router = Router()
  router.get('/', async (req, res) => {
    res.json({ data: await listStorefrontCategories(categoryListQuerySchema.parse(req.query)) })
  })
  return router
}

/**
 * POST /api/checkout/quote — prices cart lines from MongoDB. The body holds only
 * the customer's choices (no prices); every price in the answer comes from the stored product.
 */
export function createCheckoutRouter(): Router {
  const router = Router()
  router.post('/quote', async (req, res) => {
    const { items } = quoteSchema.pick({ items: true }).strict().parse(req.body)
    res.set('Cache-Control', 'no-store').json({ data: await quoteCart({ items }) })
  })
  return router
}
