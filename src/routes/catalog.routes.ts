import { Router } from 'express'
import { listStorefrontBanners } from '../services/banner.service.js'
import { listStorefrontCategories } from '../services/category.service.js'
import { quoteCart } from '../services/pricing.service.js'
import { shippingFor } from '../services/setting.service.js'
import { bannerListQuerySchema, categoryListQuerySchema } from '../validation/catalog.schemas.js'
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
 * With `countryCode` (delivery country) the answer also holds the shipping charge from
 * the saved shipping settings, in that country's currency (`shipping`), or
 * `{ ok: false, code: 'SHIPPING_UNAVAILABLE' }` when the country has no charge configured.
 */
export function createCheckoutRouter(): Router {
  const router = Router()
  router.post('/quote', async (req, res) => {
    const { items, countryCode } = quoteSchema.pick({ items: true, countryCode: true }).strict().parse(req.body)
    const quote = await quoteCart({ items })
    // Quantity rule: units of every line that can be bought, across the whole cart.
    const totalQuantity = quote.items.reduce((sum, line) => sum + (line.ok ? line.quantity : 0), 0)
    const shipping = countryCode ? await shippingFor(countryCode, totalQuantity) : null
    res.set('Cache-Control', 'no-store').json({ data: { ...quote, shipping } })
  })
  return router
}

/** GET /api/banners — active hero / sub banners (`?placement=`, `?kind=hero|sub`), in display order. */
export function createBannersRouter(): Router {
  const router = Router()
  router.get('/', async (req, res) => {
    res.json({ data: await listStorefrontBanners(bannerListQuerySchema.parse(req.query)) })
  })
  return router
}
