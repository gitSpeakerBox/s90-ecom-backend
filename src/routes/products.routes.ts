import { Router } from 'express'
import { getStorefrontProduct, listStorefrontProducts } from '../services/product.service.js'
import { productListQuerySchema } from '../validation/product.schemas.js'

/**
 * /api/products — public catalogue. Only active products with at least one
 * available size are ever returned; drafts and blocked products answer 404.
 */
export function createProductsRouter(): Router {
  const router = Router()

  router.get('/', async (req, res) => {
    res.json(await listStorefrontProducts(productListQuerySchema.parse(req.query)))
  })

  router.get('/slug/:slug', async (req, res) => {
    res.json({ data: await getStorefrontProduct({ slug: req.params.slug }) })
  })

  router.get('/:id', async (req, res) => {
    res.json({ data: await getStorefrontProduct({ id: req.params.id }) })
  })

  return router
}
