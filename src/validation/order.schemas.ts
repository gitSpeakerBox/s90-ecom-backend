import { z } from 'zod'
import { DISCOUNT_TYPES, JERSEY_ADD_ONS, JERSEY_VERSIONS,LIMITS, ORDER_STATUSES, PAYMENT_METHODS, PAYMENT_STATUSES } from '../types/enums.js'
import { addressInputSchema } from './account.schemas.js'
import { ALWAYS_REFINE, NOT_EMPTY, emailSchema, moneySchema, objectIdSchema, paginationQuerySchema, partialUpdate, phoneInputSchema } from './common.schemas.js'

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

/** POST /checkout/orders — storefront checkout (signed in or guest). */
export const createOrderSchema = z.object({
  contact: z.object({ email: emailSchema, phone: phoneInputSchema.optional() }),
  shippingAddress: shippingAddressInputSchema,
  items: z.array(orderLineInputSchema).min(1, 'the cart is empty').max(LIMITS.orderItemsMax),
  couponCode: z.string().trim().toUpperCase().max(40).optional(),
  paymentMethod: z.enum(['card', 'apple_pay'] as const),
  displayCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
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

const couponFields = z.object({
  code: z.string().trim().toUpperCase().min(3).max(40).regex(/^[A-Z0-9_-]+$/, 'use letters, numbers, - or _'),
  description: z.string().trim().max(200).optional(),
  discountType: z.enum(DISCOUNT_TYPES),
  value: moneySchema(0.01),
  minSubtotal: moneySchema().optional(),
  maxDiscount: moneySchema(0.01).optional(),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().optional(),
  usageLimit: z.number().int().min(1).optional(),
  perCustomerLimit: z.number().int().min(1).optional(),
  isActive: z.boolean().default(true),
})

function couponRules(input: unknown, ctx: z.RefinementCtx): void {
  const c = input as { discountType?: unknown; value?: unknown; maxDiscount?: unknown; startsAt?: unknown; endsAt?: unknown }
  if (c.discountType === 'percentage' && typeof c.value === 'number' && c.value > 100) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'a percentage discount cannot exceed 100' })
  }
  if (c.discountType === 'fixed' && c.maxDiscount !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['maxDiscount'], message: 'only applies to percentage discounts' })
  }
  if (c.startsAt instanceof Date && c.endsAt instanceof Date && c.endsAt <= c.startsAt) {
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'must be after startsAt' })
  }
}

export const createCouponSchema = couponFields.superRefine(couponRules, ALWAYS_REFINE)
export const updateCouponSchema = partialUpdate(couponFields)
  .refine(...NOT_EMPTY)
  .superRefine(couponRules, ALWAYS_REFINE)
