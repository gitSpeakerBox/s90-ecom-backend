import { z } from 'zod'
import { JERSEY_SIZE_TYPES, LIMITS, PRODUCT_GENDERS, PRODUCT_STATUSES, PRODUCT_TYPES, sizeProblem, type ProductType } from '../types/enums.js'
import {
  ALWAYS_REFINE,
  NOT_EMPTY,
  booleanQuerySchema,
  csvQuerySchema,
  imageSchema,
  localizedTextSchema,
  moneySchema,
  objectIdSchema,
  paginationQuerySchema,
  partialLocalizedTextSchema,
  partialUpdate,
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

const DEFAULT_CUSTOMIZATION = {
  nameNumber: { enabled: false, price: 0 },
  // New jerseys: Stadium is off until the admin enables it.
  stadium: { enabled: false },
  authenticVersion: { enabled: false, price: 0 },
  shorts: { enabled: false, price: 0 },
  track: { enabled: false, price: 0 },
}

/** Jersey options; for a new product Stadium (no surcharge) and every paid option are off. */
export const productCustomizationInputSchema = z.object({
  nameNumber: pricedOptionInputSchema.default(DEFAULT_CUSTOMIZATION.nameNumber),
  stadium: z.object({ enabled: z.boolean() }).default(DEFAULT_CUSTOMIZATION.stadium),
  authenticVersion: pricedOptionInputSchema.default(DEFAULT_CUSTOMIZATION.authenticVersion),
  shorts: pricedOptionInputSchema.default(DEFAULT_CUSTOMIZATION.shorts),
  track: pricedOptionInputSchema.default(DEFAULT_CUSTOMIZATION.track),
})

const PAID_OPTION_KEYS = ['nameNumber', 'authenticVersion', 'shorts', 'track'] as const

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
  /** Jerseys: men's, women's or kids' sizes (required for a new jersey; not used by shoes or clothes). */
  sizeType: z.enum(JERSEY_SIZE_TYPES).optional(),
  /** Shoes: men's, women's or kids' (optional; not used by jerseys or clothes). */
  gender: z.enum(PRODUCT_GENDERS).optional(),
  status: z.enum(PRODUCT_STATUSES).default('draft'),
  slug: slugSchema,
  sku: skuSchema,
  name: localizedTextSchema,
  description: partialLocalizedTextSchema().optional(),
  features: z.array(partialLocalizedTextSchema(300)).max(20).default([]),
  brand: z.string().trim().max(120).optional(),
  team: z.string().trim().max(120).optional(),
  // Every product belongs to at least one category of its type.
  categoryIds: z.array(objectIdSchema, { error: 'Choose a category.' }).min(1, 'Choose a category.').max(20),
  badgeIds: z.array(objectIdSchema).max(20).default([]),
  images: z.array(imageSchema).max(LIMITS.imagesPerProduct).default([]),
  variants: z.array(productVariantInputSchema).max(LIMITS.variantsPerProduct).default([]),
  price: moneySchema(0.01),
  originalPrice: moneySchema(0.01).optional(),
  attributes: productAttributesInputSchema.default({}),
  customization: productCustomizationInputSchema.default(DEFAULT_CUSTOMIZATION),
  isFeatured: z.boolean().default(false),
})

/**
 * Same cross-field rules as the Product model, reported before touching the
 * database. Runs even when other fields failed (ALWAYS_REFINE), so every value
 * is type-checked before use.
 */
function productRules(input: unknown, ctx: z.RefinementCtx): void {
  const p = input as Record<string, unknown>
  const type = (PRODUCT_TYPES as readonly unknown[]).includes(p.type) ? (p.type as ProductType) : undefined
  const variants = Array.isArray(p.variants) ? (p.variants as { size?: unknown; isAvailable?: unknown }[]) : undefined
  const sizeType = typeof p.sizeType === 'string' ? (p.sizeType as (typeof JERSEY_SIZE_TYPES)[number]) : undefined
  if ((type === 'shoe' || type === 'clothes') && sizeType) ctx.addIssue({ code: 'custom', path: ['sizeType'], message: 'is only used for jerseys' })
  if ((type === 'jersey' || type === 'clothes') && typeof p.gender === 'string') ctx.addIssue({ code: 'custom', path: ['gender'], message: 'is only used for shoes' })
  // Jersey sizes are checked here when the size type is sent (otherwise by the model, against the stored one).
  if (type && variants && (type === 'shoe' || type === 'clothes' || (type === 'jersey' && sizeType))) {
    const seen = new Set<string>()
    variants.forEach((v, i) => {
      if (typeof v?.size !== 'string') return
      const problem = sizeProblem(type, sizeType, v.size)
      if (problem) ctx.addIssue({ code: 'custom', path: ['variants', i, 'size'], message: problem })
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
    for (const key of PAID_OPTION_KEYS) {
      const option = options[key]
      if (option?.enabled !== true) continue
      if (type === 'shoe' || type === 'clothes') ctx.addIssue({ code: 'custom', path: ['customization', key, 'enabled'], message: 'is only available for jerseys' })
      else if (type === 'jersey' && !(typeof option.price === 'number' && option.price > 0)) {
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

/**
 * Create / update bodies. Images are not part of them: they are uploaded
 * through the image endpoints (multipart), so every stored image is a
 * Cloudinary asset with a public ID — never a client-supplied URL or base64.
 */
const productBodyFields = productFields.omit({ images: true })

export const createProductSchema = productBodyFields.superRefine((input, ctx) => {
  productRules(input, ctx)
  const p = input as Record<string, unknown>
  if (p.type === 'jersey' && !p.sizeType) ctx.addIssue({ code: 'custom', path: ['sizeType'], message: "choose men's, women's or kids' sizes" })
}, ALWAYS_REFINE)

/**
 * Partial update: fields not sent keep their stored values (no defaults).
 * Objects and lists that are sent (name, description, variants, categoryIds,
 * attributes…) replace the stored value; `customization` is merged per option.
 */
export const updateProductSchema = partialUpdate(productBodyFields)
  .extend({
    customization: partialUpdate(productCustomizationInputSchema).optional(),
    // null clears these optional fields.
    sizeType: z.enum(JERSEY_SIZE_TYPES).nullable().optional(),
    gender: z.enum(PRODUCT_GENDERS).nullable().optional(),
    description: partialLocalizedTextSchema().nullable().optional(),
    brand: z.string().trim().max(120).nullable().optional(),
    team: z.string().trim().max(120).nullable().optional(),
    originalPrice: moneySchema(0.01).nullable().optional(),
  })
  .refine(...NOT_EMPTY)
  .superRefine(productRules, ALWAYS_REFINE)

/** Block / unblock / publish: PATCH /admin/products/:id/status. */
export const productStatusUpdateSchema = z.object({ status: z.enum(PRODUCT_STATUSES) })

/** One size on or off: PATCH /admin/products/:id/variants/:size. */
export const variantAvailabilitySchema = z.object({ isAvailable: z.boolean() })

/** Cloudinary public ID of a stored product image. */
export const imagePublicIdSchema = z.string().trim().min(1).max(255).regex(/^[\w\-/.]+$/, 'is not a valid image ID')

export const imageReferenceSchema = z.object({ publicId: imagePublicIdSchema })

/** New image order (first = main image); must list exactly the product's images. */
export const imageOrderSchema = z.object({
  publicIds: z
    .array(imagePublicIdSchema)
    .min(1)
    .max(LIMITS.imagesPerProduct)
    .refine((ids) => new Set(ids).size === ids.length, 'contains duplicates'),
})

export const PRODUCT_SORTS = ['featured', 'newest', 'price-asc', 'price-desc'] as const

const listFields = {
  type: z.enum(PRODUCT_TYPES).optional(),
  /** Category ID or slug; includes its sub-categories. */
  category: z.union([objectIdSchema, slugSchema]).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  /** Men / women / kids: jerseys by size type, shoes by their gender (clothes never match). */
  gender: z.enum(PRODUCT_GENDERS).optional(),
  sizes: csvQuerySchema.optional(),
  teams: csvQuerySchema.optional(),
  brands: csvQuerySchema.optional(),
  colors: csvQuerySchema.optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  featured: booleanQuerySchema.optional(),
}

/** Reported together with other query errors (ALWAYS_REFINE), so values are type-checked. */
function priceRange(input: unknown, ctx: z.RefinementCtx): void {
  const q = input as { minPrice?: unknown; maxPrice?: unknown }
  if (typeof q.minPrice === 'number' && typeof q.maxPrice === 'number' && q.minPrice > q.maxPrice) {
    ctx.addIssue({ code: 'custom', path: ['maxPrice'], message: 'must be at least minPrice' })
  }
}

/** GET /products — storefront listing (active products only, server-side pagination and filters). */
export const productListQuerySchema = paginationQuerySchema
  .extend({
    ...listFields,
    sort: z.enum(PRODUCT_SORTS).default('featured'),
    /** `card` (default): listing cards. `full`: complete product-page data (storefront catalogue loading). */
    view: z.enum(['card', 'full']).default('card'),
  })
  .superRefine(priceRange, ALWAYS_REFINE)

/** GET /products/filters — the filter drawer's options and counts for one product type. */
export const productFilterOptionsQuerySchema = z.object({ type: z.enum(PRODUCT_TYPES) })

/** GET /admin/products — every status, newest first by default. */
export const adminProductListQuerySchema = paginationQuerySchema
  .extend({ ...listFields, status: z.enum(PRODUCT_STATUSES).optional(), sort: z.enum(PRODUCT_SORTS).default('newest') })
  .superRefine(priceRange, ALWAYS_REFINE)
