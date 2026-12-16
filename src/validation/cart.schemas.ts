import { z } from 'zod'
import { JERSEY_ADD_ONS, JERSEY_VERSIONS, LIMITS } from '../types/enums.js'
import { objectIdSchema } from './common.schemas.js'

/**
 * /api/cart requests (the signed-in customer's own cart). Prices sent here are
 * only the price last shown to the customer: they are stored for display and
 * never used to price a quote or an order.
 */

/** A line is identified by product, size and option notes (as in the storefront). */
const lineKeyFields = {
  productSlug: z.string().trim().min(1).max(LIMITS.slugMax),
  size: z
    .union([z.string(), z.number()])
    .optional()
    .transform((v) => String(v ?? '').trim())
    .pipe(z.string().max(10)),
  options: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
}

const selectionSchema = z.strictObject({
  version: z.enum(JERSEY_VERSIONS).optional(),
  addOn: z.enum(JERSEY_ADD_ONS).optional(),
  nameNumber: z
    .strictObject({
      name: z.string().trim().max(14).optional(),
      number: z.string().trim().regex(/^\d{0,2}$/, 'must be 1–2 digits').optional(),
    })
    .optional(),
  badgeIds: z.array(objectIdSchema).max(10).optional(),
})

/** Image shown in the cart: an https URL or a storefront path (plus http://localhost outside production); anything else is not kept. */
const imageSchema = z
  .string()
  .max(2000)
  .optional()
  .transform((v) => {
    if (!v) return undefined
    if (/^(https:\/\/|\/(?!\/))\S*$/i.test(v)) return v
    // Local development images only — checked when the request is validated, not at start-up.
    return process.env.NODE_ENV !== 'production' && /^http:\/\/localhost[:/]\S*$/i.test(v) ? v : undefined
  })

/** POST /cart/items — add a line (same product, size and options → quantities add up). */
export const addCartItemSchema = z.strictObject({
  ...lineKeyFields,
  productId: objectIdSchema.optional(),
  selection: selectionSchema.optional(),
  quantity: z.number().int().min(1).max(LIMITS.quantityMax).default(1),
  price: z.number().min(0).max(LIMITS.priceMax),
  name: z.string().max(300).optional(),
  image: imageSchema,
  brandOrTeam: z.string().max(LIMITS.nameMax).optional(),
  addedAt: z.number().int().positive().optional(),
})

/** PATCH /cart/items — set a line's quantity (0 removes the line). */
export const updateCartItemSchema = z.strictObject({
  ...lineKeyFields,
  quantity: z.number().int().min(0).max(LIMITS.quantityMax),
})

export type AddCartItemInput = z.infer<typeof addCartItemSchema>
export type UpdateCartItemInput = z.infer<typeof updateCartItemSchema>
