import { z } from 'zod'
import { BADGE_STYLES, BADGE_TYPES, BANNER_KINDS, BANNER_PLACEMENTS, heroRuleOf, PLACEMENTS_BY_KIND, PRODUCT_TYPES } from '../types/enums.js'
import { ALWAYS_REFINE, NOT_EMPTY, booleanQuerySchema, localizedTextSchema, moneySchema, objectIdSchema, partialLocalizedTextSchema, partialUpdate, slugSchema } from './common.schemas.js'

/** Category, Badge and Banner requests (Admin › Categories, Badges, Hero / Sub Banners). */

/* ───────────── Category ───────────── */

/** Category fields (categories have no image). */
const categoryFields = z.object({
  /** Optional: created from the English name when not sent. */
  slug: slugSchema.optional(),
  name: localizedTextSchema,
  type: z.enum(PRODUCT_TYPES),
  isActive: z.boolean().default(true),
  showInMenu: z.boolean().default(true),
  menuOrder: z.number().int().min(0).default(0),
  parentId: objectIdSchema.nullable().optional(),
})

export const createCategorySchema = categoryFields
/** Partial update: at least one field. */
export const updateCategorySchema = partialUpdate(categoryFields).refine(...NOT_EMPTY)

export const categoryListQuerySchema = z.object({
  type: z.enum(PRODUCT_TYPES).optional(),
  menu: booleanQuerySchema.optional(),
})

/* ───────────── Badge ───────────── */

// The badge image is never sent as a URL: it is uploaded as the multipart `image` file
// (stored in Cloudinary). `removeImage: true` clears it on update.
const badgeFields = z.object({
  type: z.enum(BADGE_TYPES),
  name: localizedTextSchema,
  price: moneySchema().default(0),
  style: z.enum(BADGE_STYLES).default('light'),
  isActive: z.boolean().default(true),
})

export const createBadgeSchema = badgeFields.strict()
export const updateBadgeFieldsSchema = partialUpdate(badgeFields)
  .extend({ removeImage: z.literal(true).optional() })
  .strict()
export const updateBadgeSchema = updateBadgeFieldsSchema.refine(...NOT_EMPTY)

/* ───────────── Banner ───────────── */

const bannerContentSchema = z.object({
  eyebrow: partialLocalizedTextSchema(80).optional(),
  title: partialLocalizedTextSchema(160).optional(),
  text: partialLocalizedTextSchema(400).optional(),
  buttonLabel: partialLocalizedTextSchema(40).optional(),
})

/**
 * The image is not part of the body: it is uploaded as a file (multipart field
 * `image`, JSON fields in `data`) and stored in Cloudinary, like product images.
 */
const bannerFields = z.object({
  kind: z.enum(BANNER_KINDS),
  placement: z.enum(BANNER_PLACEMENTS),
  content: bannerContentSchema.default({}),
  categoryId: objectIdSchema.nullable().optional(),
  link: z
    .string()
    .trim()
    .max(500)
    .regex(/^(\/[^\s]*|#[\w-]+|https:\/\/\S+)$/i, 'must be a path like /jerseys or an https URL')
    .optional(),
  displayOrder: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
})

export const createBannerSchema = bannerFields.superRefine((input, ctx) => {
  const b = input as { kind?: unknown; placement?: unknown; categoryId?: unknown; link?: unknown }
  if ((b.kind === 'hero' || b.kind === 'sub') && typeof b.placement === 'string') {
    if (!(PLACEMENTS_BY_KIND[b.kind] as readonly string[]).includes(b.placement)) {
      ctx.addIssue({ code: 'custom', path: ['placement'], message: `is not a ${b.kind} banner placement` })
    }
  }
  const hero = b.kind === 'hero' && typeof b.placement === 'string' ? heroRuleOf(b.placement) : null
  if (hero?.section === 'home') {
    // Home hero: the placement is the product type; it opens that type's page.
    if (b.categoryId) ctx.addIssue({ code: 'custom', path: ['categoryId'], message: 'Home banners have no category; choose the product type instead' })
  } else if (hero?.section === 'page') {
    if (!b.categoryId) ctx.addIssue({ code: 'custom', path: ['categoryId'], message: 'choose a category' })
  } else if (!b.categoryId && !b.link) {
    ctx.addIssue({ code: 'custom', path: ['link'], message: 'a banner needs a category or a link' })
  }
}, ALWAYS_REFINE)
/** Partial update; a multipart update may carry only a new image file. */
export const updateBannerFieldsSchema = partialUpdate(bannerFields)
export const updateBannerSchema = updateBannerFieldsSchema.refine(...NOT_EMPTY)

export const bannerListQuerySchema = z.object({
  placement: z.enum(BANNER_PLACEMENTS).optional(),
  kind: z.enum(BANNER_KINDS).optional(),
})
