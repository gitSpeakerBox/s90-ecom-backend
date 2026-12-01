import { z } from 'zod'
import { BADGE_STYLES, BADGE_TYPES, BANNER_KINDS, BANNER_PLACEMENTS, PLACEMENTS_BY_KIND, PRODUCT_TYPES } from '../types/enums.js'
import { ALWAYS_REFINE, booleanQuerySchema, imageSchema, localizedTextSchema, moneySchema, objectIdSchema, partialLocalizedTextSchema, slugSchema } from './common.schemas.js'

/** Category, Badge and Banner requests (Admin › Categories, Badges, Hero / Sub Banners). */

/* ───────────── Category ───────────── */

const categoryFields = z.object({
  slug: slugSchema,
  name: localizedTextSchema,
  type: z.enum(PRODUCT_TYPES),
  image: imageSchema.optional(),
  isActive: z.boolean().default(true),
  showInMenu: z.boolean().default(true),
  menuOrder: z.number().int().min(0).default(0),
  parentId: objectIdSchema.nullable().optional(),
})

export const createCategorySchema = categoryFields
export const updateCategorySchema = categoryFields.partial().refine((v) => Object.keys(v).length > 0, 'send at least one field')

export const categoryListQuerySchema = z.object({
  type: z.enum(PRODUCT_TYPES).optional(),
  menu: booleanQuerySchema.optional(),
})

/* ───────────── Badge ───────────── */

const badgeFields = z.object({
  type: z.enum(BADGE_TYPES),
  name: localizedTextSchema,
  image: imageSchema.optional(),
  price: moneySchema().default(0),
  style: z.enum(BADGE_STYLES).default('light'),
  isActive: z.boolean().default(true),
})

export const createBadgeSchema = badgeFields.superRefine((input, ctx) => {
  const b = input as { type?: unknown; image?: unknown }
  if (b.type === 'sponsor' && !b.image) ctx.addIssue({ code: 'custom', path: ['image'], message: 'a sponsor badge needs a logo image' })
}, ALWAYS_REFINE)
export const updateBadgeSchema = badgeFields.partial().refine((v) => Object.keys(v).length > 0, 'send at least one field')

/* ───────────── Banner ───────────── */

const bannerContentSchema = z.object({
  eyebrow: partialLocalizedTextSchema(80).optional(),
  title: partialLocalizedTextSchema(160).optional(),
  text: partialLocalizedTextSchema(400).optional(),
  buttonLabel: partialLocalizedTextSchema(40).optional(),
})

const bannerFields = z.object({
  kind: z.enum(BANNER_KINDS),
  placement: z.enum(BANNER_PLACEMENTS),
  image: imageSchema,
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
  if (!b.categoryId && !b.link) ctx.addIssue({ code: 'custom', path: ['link'], message: 'a banner needs a category or a link' })
}, ALWAYS_REFINE)
export const updateBannerSchema = bannerFields.partial().refine((v) => Object.keys(v).length > 0, 'send at least one field')

export const bannerListQuerySchema = z.object({
  placement: z.enum(BANNER_PLACEMENTS).optional(),
  kind: z.enum(BANNER_KINDS).optional(),
})
