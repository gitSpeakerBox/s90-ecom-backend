import { Router, type RequestHandler } from 'express'
import { invalidateStorefrontCache } from '../../utils/cache.js'
import { createAdminAuthRouter, type AuthDeps } from '../auth.routes.js'
import { createAdminBadgesRouter } from './badges.routes.js'
import { createAdminBannersRouter } from './banners.routes.js'
import { createAdminCategoriesRouter } from './categories.routes.js'
import { createAdminCouponsRouter } from './coupons.routes.js'
import { createAdminOrdersRouter, type OrderAdminDeps } from './orders.routes.js'
import { createAdminSettingsRouter } from '../settings.routes.js'
import { createAdminProductsRouter, type ProductAdminDeps } from './products.routes.js'
import { createAdminReelsRouter } from './reels.routes.js'
import { createAdminUsersRouter } from './users.routes.js'

/**
 * Clears the storefront cache around every change to products, categories,
 * badges or banners (before, and again once the change is saved).
 */
const clearsStorefrontCache: RequestHandler = (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    invalidateStorefrontCache()
    res.on('finish', () => {
      if (res.statusCode < 400) invalidateStorefrontCache()
    })
  }
  next()
}

/**
 * /api/admin — the Admin dashboard API.
 *
 * Only /api/admin/auth/login and /logout are reachable without an admin
 * session. Everything else requires a valid admin-scope session (staff or
 * admin role, active account) and, for changes, the CSRF header. Feature
 * routers add their permission checks, e.g.:
 *   router.use('/products', auth.requirePermission('products:read'), productsRouter)
 */
export function createAdminRouter(deps: AuthDeps & ProductAdminDeps & OrderAdminDeps): Router {
  const router = Router()
  router.use('/auth', createAdminAuthRouter(deps))

  // ── Protected from here on ──
  router.use(deps.auth.requireSession('admin'), deps.auth.requireCsrf)
  router.use('/products', clearsStorefrontCache, createAdminProductsRouter(deps))
  router.use('/categories', clearsStorefrontCache, createAdminCategoriesRouter(deps))
  router.use('/badges', clearsStorefrontCache, createAdminBadgesRouter(deps))
  router.use('/banners', clearsStorefrontCache, createAdminBannersRouter(deps))
  router.use('/reels', clearsStorefrontCache, createAdminReelsRouter(deps))
  router.use('/coupons', createAdminCouponsRouter(deps))
  router.use('/settings', createAdminSettingsRouter(deps.auth))
  router.use('/users', createAdminUsersRouter(deps.auth))
  router.use('/orders', createAdminOrdersRouter(deps))

  return router
}
