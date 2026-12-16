import { z } from 'zod'
import { DISCOUNT_TYPES, FLAT_COUPON_MIN_ORDER, JERSEY_ADD_ONS, JERSEY_VERSIONS, LIMITS, PRODUCT_TYPES, ORDER_STATUSES, PAYMENT_METHODS, PAYMENT_STATUSES } from '../types/enums.js'
import { addressInputSchema } from './account.schemas.js'
import { ALWAYS_REFINE, NOT_EMPTY, booleanQuerySchema, emailSchema, localizedTextSchema, moneySchema, objectIdSchema, paginationQuerySchema, partialUpdate, phoneInputSchema } from './common.schemas.js'

/**
 * Order, checkout and coupon requests.
 *
 * Checkout requests never contain prices: the client sends WHAT was chosen
 * (product, size, options, badges, coupon) and the server prices every line
 * from the database. This keeps prices tamper-proof.
 */

// Strict: unknown fields (e.g. a "price" from the browser) are rejected, not silently dropped.
export const orderLineInputSchema = z.strictObject({
  productId: objectIdSchema,
  size: z.string().trim().min(1).max(10),
  quantity: z.number().int().min(1).max(LIMITS.quantityMax),
  /**
   * Jersey options (rejected for shoes by the pricing service).
   * `version` omitted = the product's default version (Stadium, or Authentic when Stadium is switched off).
   */
  version: z.enum(JERSEY_VERSIONS).optional(),
  /** Optional add-on: matching Shorts or Track (one per line). */
  addOn: z.enum(JERSEY_ADD_ONS).optional(),
  nameNumber: z
    .object({
      name: z.string().trim().toUpperCase().max(14).regex(/^[A-Z .'-]*$/, 'use letters only').optional(),
      number: z.string().trim().regex(/^\d{0,2}$/, 'must be 1–2 digits').optional(),
    })
    .refine((v) => Boolean(v.name || v.number), 'enter a name or a number')
    .optional(),
  badgeIds: z.array(objectIdSchema).max(10).default([]),
})

const shippingAddressInputSchema = addressInputSchema.omit({ label: true, isDefault: true })

/** A coupon code as a customer types or pastes it (spaces around it ignored, any case). */
const checkoutCouponCode = z.string().trim().toUpperCase().min(1, 'enter a coupon code').max(40)

/**
 * POST /checkout/orders — storefront checkout (signed in or guest). Strict: a
 * price, discount or total sent by the browser is rejected, never used. A
 * coupon is chosen by its ID (Admin › Coupons promotion; signed-in customers only).
 */
export const createOrderSchema = z.strictObject({
  contact: z.strictObject({ email: emailSchema, phone: phoneInputSchema.optional() }),
  shippingAddress: shippingAddressInputSchema.strict(),
  items: z.array(orderLineInputSchema).min(1, 'the cart is empty').max(LIMITS.orderItemsMax),
  /** Coupon chosen in the dropdown… */
  couponId: objectIdSchema.optional(),
  /** …or typed by the customer (one coupon per order: not both). */
  couponCode: checkoutCouponCode.optional(),
  paymentMethod: z.enum(['card', 'apple_pay'] as const),
  /** Accepted for older clients but NOT used: the order's display currency comes from the delivery country (Qatar: QAR). */
  displayCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
}).refine((o) => !(o.couponId && o.couponCode), { path: ['couponCode'], message: 'one coupon per order: send couponId or couponCode' })

/** POST /checkout/coupons — the cart's choices (no prices), to list the coupons with their status (+ a typed coupon's `code`). */
export const checkoutCouponsSchema = z.strictObject({
  items: z.array(orderLineInputSchema).max(LIMITS.orderItemsMax),
  code: checkoutCouponCode.optional(),
})

/** POST /checkout/coupons/apply — a typed coupon code checked against the cart. */
export const applyCouponCodeSchema = z.strictObject({
  items: z.array(orderLineInputSchema).max(LIMITS.orderItemsMax),
  code: checkoutCouponCode,
})

/**
 * A Manual Order line: like a checkout line, but Shorts and Track can both be
 * chosen (`addOns`). Still no prices — the server prices every option.
 */
export const manualOrderLineInputSchema = orderLineInputSchema
  .extend({ addOns: z.array(z.enum(JERSEY_ADD_ONS)).max(JERSEY_ADD_ONS.length).default([]) })
  .refine((l) => new Set(l.addOns).size === l.addOns.length, { path: ['addOns'], message: 'an add-on was selected twice' })
  .refine((l) => !(l.addOn && l.addOns.length), { path: ['addOn'], message: 'send either addOn or addOns' })

/**
 * POST /admin/orders — Admin › Orders › Manual Order. Cash on delivery and
 * Link Payment are allowed here (not at checkout). The customer's phone is the
 * shipping address phone.
 */
export const createManualOrderSchema = z.strictObject({
  contact: z.strictObject({ email: emailSchema }),
  shippingAddress: shippingAddressInputSchema.extend({ region: z.string().trim().min(1).max(80) }).strict(),
  items: z.array(manualOrderLineInputSchema).min(1, 'add at least one product').max(LIMITS.orderItemsMax),
  couponCode: z.string().trim().toUpperCase().max(40).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS),
  notes: z.string().trim().max(1000).optional(),
})

/** POST /checkout/quote — price a cart without creating an order. */
export const quoteSchema = z.object({
  items: z.array(orderLineInputSchema).min(1).max(LIMITS.orderItemsMax),
  couponCode: z.string().trim().toUpperCase().max(40).optional(),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(),
})

/**
 * PATCH /admin/orders/:orderNumber/payment — records the outcome of an order's
 * payment (until a payment provider confirms payments automatically).
 */
export const updateOrderPaymentSchema = z.strictObject({
  paymentStatus: z.enum(['paid', 'failed', 'cancelled'] as const),
  note: z.string().trim().max(500).optional(),
})

/** PATCH /admin/orders/:orderNumber/status */
export const updateOrderStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  note: z.string().trim().max(500).optional(),
})

export const orderListQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
})

/* ───────────── Coupon ───────────── */

/**
 * A coupon has a discount code and/or is a storefront promotion (Admin ›
 * Coupons: English + Arabic name, product type, optional category). The
 * promotion image is not part of the body: it is uploaded as the multipart
 * `image` file (fields as JSON in `data`) and stored in Cloudinary.
 */
const couponFields = z.object({
  /** Code customers type at checkout; null removes it (update). */
  code: z.string().trim().toUpperCase().min(3).max(40).regex(/^[A-Z0-9_-]+$/, 'use letters, numbers, - or _').nullable().optional(),
  name: localizedTextSchema.optional(),
  /** Jerseys, shoes or both. */
  productTypes: z
    .array(z.enum(PRODUCT_TYPES))
    .min(1, 'choose at least one product type (Jerseys, Shoes, Clothes)')
    .max(PRODUCT_TYPES.length)
    .refine((v) => new Set(v).size === v.length, 'lists a product type twice')
    .optional(),
  /** Only with a single product type; null / omitted = the whole product type(s). */
  categoryId: objectIdSchema.nullable().optional(),
  description: z.string().trim().max(200).optional(),
  discountType: z.enum(DISCOUNT_TYPES),
  /** Percentage (up to 100) or a fixed amount in QAR. */
  value: moneySchema(0.01),
  /** Minimum eligible order amount (QAR); null clears it. Flat promotions: at least QAR 200. */
  minSubtotal: moneySchema().nullable().optional(),
  maxDiscount: moneySchema(0.01).optional(),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().optional(),
  usageLimit: z.number().int().min(1).optional(),
  perCustomerLimit: z.number().int().min(1).optional(),
  isActive: z.boolean().default(true),
})

function couponRules(input: unknown, ctx: z.RefinementCtx): void {
  const c = input as { discountType?: unknown; value?: unknown; maxDiscount?: unknown; startsAt?: unknown; endsAt?: unknown; productTypes?: unknown; categoryId?: unknown }
  if (c.discountType === 'percentage' && typeof c.value === 'number' && c.value > 100) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'a percentage discount cannot exceed 100' })
  }
  if (c.discountType === 'fixed' && c.maxDiscount !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['maxDiscount'], message: 'only applies to percentage discounts' })
  }
  if (c.startsAt instanceof Date && c.endsAt instanceof Date && c.endsAt <= c.startsAt) {
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'must be after startsAt' })
  }
  if (c.categoryId && Array.isArray(c.productTypes) && c.productTypes.length !== 1) {
    ctx.addIssue({ code: 'custom', path: ['categoryId'], message: 'a category can only be chosen for one product type' })
  }
}

/** A flat-discount promotion applies from a minimum order of at least QAR 200, and the discount cannot exceed it. */
function flatPromotionRules(input: unknown, ctx: z.RefinementCtx): void {
  const c = input as { name?: unknown; productTypes?: unknown; discountType?: unknown; value?: unknown; minSubtotal?: unknown }
  if (c.discountType !== 'fixed' || (c.name === undefined && c.productTypes === undefined)) return
  if (typeof c.minSubtotal !== 'number') {
    ctx.addIssue({ code: 'custom', path: ['minSubtotal'], message: 'is required for a flat discount' })
  } else if (c.minSubtotal < FLAT_COUPON_MIN_ORDER) {
    ctx.addIssue({ code: 'custom', path: ['minSubtotal'], message: `must be at least QAR ${FLAT_COUPON_MIN_ORDER}` })
  } else if (typeof c.value === 'number' && c.value > c.minSubtotal) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'cannot exceed the minimum eligible order amount' })
  }
}

function creationRules(input: unknown, ctx: z.RefinementCtx): void {
  const c = input as { code?: unknown; name?: unknown; productTypes?: unknown; categoryId?: unknown }
  const promotion = c.name !== undefined || c.productTypes !== undefined || Boolean(c.categoryId)
  if (!promotion && c.code === undefined) ctx.addIssue({ code: 'custom', path: ['name'], message: 'is required' })
  if (promotion && c.name === undefined) ctx.addIssue({ code: 'custom', path: ['name'], message: 'is required' })
  if (promotion && c.productTypes === undefined) ctx.addIssue({ code: 'custom', path: ['productTypes'], message: 'choose at least one product type (Jerseys, Shoes, Clothes)' })
}

export const createCouponSchema = couponFields
  .strict()
  .superRefine(couponRules, ALWAYS_REFINE)
  .superRefine(flatPromotionRules, ALWAYS_REFINE)
  .superRefine(creationRules, ALWAYS_REFINE)
/** Partial update; a multipart update may carry only a new image file. */
export const updateCouponFieldsSchema = partialUpdate(couponFields).strict().superRefine(couponRules, ALWAYS_REFINE).superRefine(flatPromotionRules, ALWAYS_REFINE)
export const updateCouponSchema = partialUpdate(couponFields)
  .strict()
  .refine(...NOT_EMPTY)
  .superRefine(couponRules, ALWAYS_REFINE)
  .superRefine(flatPromotionRules, ALWAYS_REFINE)

/** Admin › Coupons list filters. */
export const adminCouponListQuerySchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  productType: z.enum(PRODUCT_TYPES).optional(),
  active: booleanQuerySchema.optional(),
})

/** Storefront: active promotions of a product type, optionally only those for one category (+ the whole type). */
export const activeCouponQuerySchema = z.object({
  productType: z.enum(PRODUCT_TYPES).optional(),
  categoryId: objectIdSchema.optional(),
})
