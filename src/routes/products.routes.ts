import { Router } from 'express'
import type { StorefrontRateLimiters } from '../middleware/rateLimit.js'
import { cached, cacheKey } from '../utils/cache.js'
import { getStorefrontProduct, listStorefrontProducts, storefrontFilterOptions } from '../services/product.service.js'
import { productFilterOptionsQuerySchema, productListQuerySchema } from '../validation/product.schemas.js'

/**
 * /api/products — public catalogue. Only active products with at least one
 * available size are ever returned; drafts and blocked products answer 404.
 */
/** Public catalogue data: browsers and CDNs may reuse it for a minute (the server cache is cleared on Admin changes). */
export const PUBLIC_CACHE = 'public, max-age=60, stale-while-revalidate=120'
const TTL_MS = 60_000

export function createProductsRouter(limiters: Pick<StorefrontRateLimiters, 'productSearch'>): Router {
  const router = Router()

  router.get('/', limiters.productSearch, async (req, res) => {
    const query = productListQuerySchema.parse(req.query)
    res.set('Cache-Control', PUBLIC_CACHE).json(await cached(cacheKey('products', query), TTL_MS, () => listStorefrontProducts(query)))
  })

  /** GET /api/products/filters?type=jersey|shoe|clothes — filter options with product counts (no product data). */
  router.get('/filters', async (req, res) => {
    const { type } = productFilterOptionsQuerySchema.parse(req.query)
    res.set('Cache-Control', PUBLIC_CACHE).json({ data: await cached(`product-filters:${type}`, TTL_MS, () => storefrontFilterOptions(type)) })
  })

  router.get('/slug/:slug', async (req, res) => {
    const slug = req.params.slug
    res.set('Cache-Control', PUBLIC_CACHE).json({ data: await cached(`product-slug:${slug}`, TTL_MS, () => getStorefrontProduct({ slug })) })
  })

  router.get('/:id', async (req, res) => {
    const id = req.params.id
    res.set('Cache-Control', PUBLIC_CACHE).json({ data: await cached(`product-id:${id}`, TTL_MS, () => getStorefrontProduct({ id })) })
  })

  return router
}
