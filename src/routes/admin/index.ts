import { Router } from 'express'
import { createAdminAuthRouter, type AuthDeps } from '../auth.routes.js'
import { createAdminBadgesRouter } from './badges.routes.js'
import { createAdminBannersRouter } from './banners.routes.js'
import { createAdminCategoriesRouter } from './categories.routes.js'
import { createAdminCouponsRouter } from './coupons.routes.js'
import { createAdminOrdersRouter, type OrderAdminDeps } from './orders.routes.js'
import { createAdminSettingsRouter } from '../settings.routes.js'
import { createAdminProductsRouter, type ProductAdminDeps } from './products.routes.js'
import { createAdminUsersRouter } from './users.routes.js'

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
  router.use('/products', createAdminProductsRouter(deps))
  router.use('/categories', createAdminCategoriesRouter(deps))
  router.use('/badges', createAdminBadgesRouter(deps))
  router.use('/banners', createAdminBannersRouter(deps))
  router.use('/coupons', createAdminCouponsRouter(deps))
  router.use('/settings', createAdminSettingsRouter(deps.auth))
  router.use('/users', createAdminUsersRouter(deps.auth))
  router.use('/orders', createAdminOrdersRouter(deps))

  return router
}
