import { Router } from 'express'
import { createSessionCookies } from '../auth/cookies.js'
import { createFirebaseVerifier, unconfiguredFirebase } from '../auth/firebase.js'
import type { AppConfig } from '../config/env.js'
import { createAuthMiddleware } from '../middleware/auth.js'
import { createAuthRateLimiters, createStorefrontRateLimiters } from '../middleware/rateLimit.js'
import { createAccountRouter } from './account.routes.js'
import { createAdminRouter } from './admin/index.js'
import { createAuthRouter } from './auth.routes.js'
import { createCartRouter } from './cart.routes.js'
import { createBannersRouter, createCategoriesRouter, createCheckoutRouter, createCouponsRouter, createReelsRouter } from './catalog.routes.js'
import { createHealthRouter } from './health.routes.js'
import { createPaymentsRouter } from './payments.routes.js'
import { createProductsRouter } from './products.routes.js'
import { createSettingsRouter } from './settings.routes.js'
import { createCloudinaryStorage, unconfiguredStorage } from '../services/imageStorage.js'

/**
 * All API routes, mounted under /api by the app.
 * Feature routers (products, categories, orders...) will be added here.
 */
export function createApiRouter(config: AppConfig): Router {
  const cookies = createSessionCookies(config.cookies)
  const deps = {
    cookies,
    auth: createAuthMiddleware(cookies),
    limiters: createAuthRateLimiters(),
    storefrontLimiters: createStorefrontRateLimiters(),
    // Google / phone sign-in when a Firebase project is configured; otherwise it answers 503.
    firebase: config.firebase ? createFirebaseVerifier(config.firebase) : unconfiguredFirebase,
    // Images go to Cloudinary when it is configured; otherwise image endpoints answer 503.
    storage: config.cloudinary ? createCloudinaryStorage(config.cloudinary) : unconfiguredStorage,
    storageConfigured: config.cloudinary !== null,
    // Payment links open the storefront's payment page.
    paymentLinkBaseUrl: config.frontendOrigins[0] ?? 'http://localhost:5173',
  }

  const router = Router()
  router.use('/health', createHealthRouter(config.nodeEnv))
  router.use('/auth', createAuthRouter(deps))
  router.use('/products', createProductsRouter(deps.storefrontLimiters))
  router.use('/categories', createCategoriesRouter())
  router.use('/banners', createBannersRouter())
  router.use('/reels', createReelsRouter())
  router.use('/coupons', createCouponsRouter())
  router.use('/settings', createSettingsRouter())
  router.use('/checkout', createCheckoutRouter(deps.auth, deps.storefrontLimiters))
  router.use('/payments', createPaymentsRouter(deps.storefrontLimiters))
  router.use('/account', createAccountRouter(deps.auth, deps.storefrontLimiters))
  router.use('/cart', createCartRouter(deps.auth))
  router.use('/admin', createAdminRouter(deps))
  return router
}
