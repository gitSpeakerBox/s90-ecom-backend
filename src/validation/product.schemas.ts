import { z } from 'zod'
import { LIMITS, PRODUCT_STATUSES, PRODUCT_TYPES, SIZES_BY_TYPE } from '../types/enums.js'
import {
  ALWAYS_REFINE,
  booleanQuerySchema,
  csvQuerySchema,
  imageSchema,
  localizedTextSchema,
  moneySchema,
  objectIdSchema,
  paginationQuerySchema,
  partialLocalizedTextSchema,
  skuSchema,
  slugSchema,
} from './common.schemas.js'

/** Product requests (Admin › Products) and storefront listing queries. */

export const productVariantInputSchema = z.object({
  size: z.string().trim().min(1).max(10),
  sku: skuSchema.optional(),
  isAvailable: z.boolean().default(true),
  chestInches: z.string().trim().max(40).optional(),
  sizeUs: z.number().min(0).max(30).optional(),
  sizeUk: z.number().min(0).max(30).optional(),
  width: z.string().trim().max(40).optional(),
})

const pricedOptionInputSchema = z.object({ enabled: z.boolean(), price: moneySchema() })

export const productCustomizationInputSchema = z.object({
  nameNumber: pricedOptionInputSchema.default({ enabled: false, price: 0 }),
  authenticVersion: pricedOptionInputSchema.default({ enabled: false, price: 0 }),
  shorts: pricedOptionInputSchema.default({ enabled: false, price: 0 }),
})

export const productAttributesInputSchema = z.object({
  material: z.string().trim().max(200).optional(),
  color: z.string().trim().max(80).optional(),
  colorFamily: z.string().trim().toLowerCase().max(40).optional(),
  colorHex: z.string().trim().regex(/^#[0-9a-f]{6}$/i, 'must be a hex colour like #1a2b3c').optional(),
  fit: z.string().trim().max(80).optional(),
  upperMaterial: z.string().trim().max(120).optional(),
  liningMaterial: z.string().trim().max(120).optional(),
  soleMaterial: z.string().trim().max(120).optional(),
  closureType: z.string().trim().max(80).optional(),
})

const productFields = z.object({
  type: z.enum(PRODUCT_TYPES),
  status: z.enum(PRODUCT_STATUSES).default('draft'),
  slug: slugSchema,
  sku: skuSchema,
  name: localizedTextSchema,
  description: partialLocalizedTextSchema().optional(),
  features: z.array(partialLocalizedTextSchema(300)).max(20).default([]),
  brand: z.string().trim().max(120).optional(),
  team: z.string().trim().max(120).optional(),
  categoryIds: z.array(objectIdSchema).max(20).default([]),
  badgeIds: z.array(objectIdSchema).max(20).default([]),
  images: z.array(imageSchema).max(LIMITS.imagesPerProduct).default([]),
  variants: z.array(productVariantInputSchema).max(LIMITS.variantsPerProduct).default([]),
  price: moneySchema(0.01),
  originalPrice: moneySchema(0.01).optional(),
  attributes: productAttributesInputSchema.default({}),
  customization: productCustomizationInputSchema.default({
    nameNumber: { enabled: false, price: 0 },
    authenticVersion: { enabled: false, price: 0 },
    shorts: { enabled: false, price: 0 },
  }),
  isFeatured: z.boolean().default(false),
})

/**
 * Same cross-field rules as the Product model, reported before touching the
 * database. Runs even when other fields failed (ALWAYS_REFINE), so every value
 * is type-checked before use.
 */
function productRules(input: unknown, ctx: z.RefinementCtx): void {
  const p = input as Record<string, unknown>
  const type = p.type === 'jersey' || p.type === 'shoe' ? p.type : undefined
  const variants = Array.isArray(p.variants) ? (p.variants as { size?: unknown; isAvailable?: unknown }[]) : undefined
  if (type && variants) {
    const allowed = SIZES_BY_TYPE[type]
    const seen = new Set<string>()
    variants.forEach((v, i) => {
      if (typeof v?.size !== 'string') return
      if (!allowed.includes(v.size)) ctx.addIssue({ code: 'custom', path: ['variants', i, 'size'], message: `"${v.size}" is not a ${type} size` })
      if (seen.has(v.size)) ctx.addIssue({ code: 'custom', path: ['variants', i, 'size'], message: `size "${v.size}" is listed twice` })
      seen.add(v.size)
    })
  }
  if (typeof p.price === 'number' && typeof p.originalPrice === 'number' && p.originalPrice <= p.price) {
    ctx.addIssue({ code: 'custom', path: ['originalPrice'], message: 'must be higher than price' })
  }
  const customization = p.customization
  if (customization && typeof customization === 'object') {
    const options = customization as Record<string, { enabled?: unknown; price?: unknown } | undefined>
    for (const key of ['nameNumber', 'authenticVersion', 'shorts'] as const) {
      const option = options[key]
      if (option?.enabled !== true) continue
      if (type === 'shoe') ctx.addIssue({ code: 'custom', path: ['customization', key, 'enabled'], message: 'is only available for jerseys' })
      else if (!(typeof option.price === 'number' && option.price > 0)) {
        ctx.addIssue({ code: 'custom', path: ['customization', key, 'price'], message: 'must be greater than 0 when enabled' })
      }
    }
  }
  if (p.status === 'active') {
    if (Array.isArray(p.images) && p.images.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['images'], message: 'an active product needs at least one image' })
    }
    if (variants && !variants.some((v) => v?.isAvailable !== false)) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'an active product needs at least one available size' })
    }
  }
  for (const key of ['categoryIds', 'badgeIds'] as const) {
    const ids = p[key]
    if (Array.isArray(ids) && new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: [key], message: 'contains duplicates' })
  }
}

export const createProductSchema = productFields.superRefine(productRules, ALWAYS_REFINE)

/** Partial update; cross-field rules apply to the fields sent (the model re-checks the merged document). */
export const updateProductSchema = productFields
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field')
  .superRefine(productRules, ALWAYS_REFINE)

export const productStatusUpdateSchema = z.object({ status: z.enum(PRODUCT_STATUSES) })

export const PRODUCT_SORTS = ['featured', 'newest', 'price-asc', 'price-desc'] as const

/** GET /products — storefront listing (server-side pagination and filters). */
export const productListQuerySchema = paginationQuerySchema.extend({
  type: z.enum(PRODUCT_TYPES).optional(),
  category: z.union([objectIdSchema, slugSchema]).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  sizes: csvQuerySchema.optional(),
  teams: csvQuerySchema.optional(),
  brands: csvQuerySchema.optional(),
  colors: csvQuerySchema.optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  featured: booleanQuerySchema.optional(),
  sort: z.enum(PRODUCT_SORTS).default('featured'),
})

/** GET /admin/products — also filters by status. */
export const adminProductListQuerySchema = productListQuerySchema.extend({
  status: z.enum(PRODUCT_STATUSES).optional(),
})
