import { Router } from 'express'
import { listStorefrontBanners } from '../services/banner.service.js'
import { listStorefrontReels } from '../services/reel.service.js'
import { reelListQuerySchema } from '../validation/reel.schemas.js'
import { listStorefrontCategories } from '../services/category.service.js'
import { listActiveCoupons } from '../services/coupon.service.js'
import { quoteCart } from '../services/pricing.service.js'
import { shippingFor } from '../services/setting.service.js'
import { bannerListQuerySchema, categoryListQuerySchema } from '../validation/catalog.schemas.js'
import { activeCouponQuerySchema, applyCouponCodeSchema, checkoutCouponsSchema, createOrderSchema, quoteSchema } from '../validation/order.schemas.js'
import type { AuthMiddleware } from '../middleware/auth.js'
import type { StorefrontRateLimiters } from '../middleware/rateLimit.js'
import { cached, cacheKey } from '../utils/cache.js'
import { PUBLIC_CACHE } from './products.routes.js'
import { applyCouponCode, listCheckoutCoupons, placeCheckoutOrderOnce } from '../services/checkout.service.js'

/** GET /api/categories — active categories for menus and collection pages (`?type=jersey|shoe|clothes`, `?menu=true`). */
export function createCategoriesRouter(): Router {
  const router = Router()
  router.get('/', async (req, res) => {
    const query = categoryListQuerySchema.parse(req.query)
    res.set('Cache-Control', PUBLIC_CACHE).json({ data: await cached(cacheKey('categories', query), 60_000, () => listStorefrontCategories(query)) })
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
export function createCheckoutRouter(auth: AuthMiddleware, limiters: StorefrontRateLimiters): Router {
  const router = Router()
  router.post('/quote', limiters.quote, async (req, res) => {
    const { items, countryCode } = quoteSchema.pick({ items: true, countryCode: true }).strict().parse(req.body)
    const quote = await quoteCart({ items })
    // Quantity rule: units of every line that can be bought, across the whole cart.
    const totalQuantity = quote.items.reduce((sum, line) => sum + (line.ok ? line.quantity : 0), 0)
    const shipping = countryCode ? await shippingFor(countryCode, totalQuantity) : null
    res.set('Cache-Control', 'no-store').json({ data: { ...quote, shipping } })
  })

  /**
   * POST /api/checkout/coupons — the Order Summary's coupon list for this cart
   * (body: the cart's choices, no prices): each active coupon with its status,
   * eligible amount and discount calculated here. Coupons the signed-in
   * customer has used are left out; guests see them as "sign in to use".
   */
  router.post('/coupons', limiters.couponList, auth.optionalSession('customer'), async (req, res) => {
    const input = checkoutCouponsSchema.parse(req.body)
    res.set('Cache-Control', 'no-store').json({ data: await listCheckoutCoupons(input, req.auth?.user ?? null) })
  })

  /**
   * POST /api/checkout/coupons/apply — checks a coupon code the customer typed
   * (body: `code` + the cart's choices). Answers the coupon with its discount,
   * or 404 COUPON_NOT_FOUND / 422 COUPON_UNAVAILABLE / 422 COUPON_NOT_ELIGIBLE /
   * 409 COUPON_ALREADY_USED / 409 COUPON_PENDING_ORDER / 401 COUPON_SIGN_IN_REQUIRED.
   */
  router.post('/coupons/apply', limiters.couponApply, auth.optionalSession('customer'), async (req, res) => {
    const input = applyCouponCodeSchema.parse(req.body)
    res.set('Cache-Control', 'no-store').json({ data: await applyCouponCode(input, req.auth?.user ?? null) })
  })

  /**
   * POST /api/checkout/orders — places the order (guest or signed in). Prices,
   * shipping and the coupon's discount are calculated here; the order is saved
   * awaiting payment, and its coupon reserved until the payment is confirmed.
   * Optional `Idempotency-Key` header: a repeat of the same request answers the
   * order already placed (200, `Idempotency-Replayed: true`) instead of placing another.
   */
  router.post('/orders', limiters.checkoutOrder, auth.optionalSession('customer'), async (req, res) => {
    const input = createOrderSchema.parse(req.body)
    const { order, replayed } = await placeCheckoutOrderOnce(input, req.auth?.user ?? null, req.get('Idempotency-Key'))
    if (replayed) res.set('Idempotency-Replayed', 'true')
    res.set('Cache-Control', 'no-store').status(replayed ? 200 : 201).json({ data: order })
  })
  return router
}

/** GET /api/banners — active hero / sub banners (`?placement=`, `?kind=hero|sub`), in display order. */
export function createBannersRouter(): Router {
  const router = Router()
  router.get('/', async (req, res) => {
    const query = bannerListQuerySchema.parse(req.query)
    res.set('Cache-Control', PUBLIC_CACHE).json({ data: await cached(cacheKey('banners', query), 60_000, () => listStorefrontBanners(query)) })
  })
  return router
}

/**
 * GET /api/reels?category=jersey|shoe|clothes — the active images and videos of a product
 * category for the product page media row, newest first (`?limit=`, default 6).
 */
export function createReelsRouter(): Router {
  const router = Router()
  router.get('/', async (req, res) => {
    const query = reelListQuerySchema.parse(req.query)
    res.set('Cache-Control', PUBLIC_CACHE).json({ data: await cached(cacheKey('reels', query), 60_000, () => listStorefrontReels(query)) })
  })
  return router
}

/**
 * GET /api/coupons/active — active coupon promotions for the storefront
 * (no query = all of them, for the announcement bar; `?productType=jersey|shoe|clothes`,
 * `?categoryId=` adds that category's coupons to the whole-type ones). Only the
 * promotion is sent: name, category, value, minimum, code and any older image.
 * Revalidated on every request so Admin changes show at once.
 */
export function createCouponsRouter(): Router {
  const router = Router()
  router.get('/active', async (req, res) => {
    res.set('Cache-Control', 'no-cache').json({ data: await listActiveCoupons(activeCouponQuerySchema.parse(req.query)) })
  })
  return router
}
