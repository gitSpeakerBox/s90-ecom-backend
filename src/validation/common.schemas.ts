import { z } from 'zod'
import { LIMITS } from '../types/enums.js'
import { isMoney } from '../utils/money.js'

/** Building blocks for request validation (Zod). */

const ARABIC_LETTERS = /\p{Script=Arabic}/u

export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'must be a valid ID')

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(LIMITS.slugMax)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be lowercase words separated by hyphens')

export const skuSchema = z
  .string()
  .trim()
  .toUpperCase()
  .max(LIMITS.skuMax)
  .regex(/^[A-Z0-9][A-Z0-9._-]*$/, 'is not a valid SKU')

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email('is not a valid email address'))

/** QAR amount: non-negative, at most two decimals. */
export const moneySchema = (min = 0) =>
  z
    .number({ error: 'must be a number' })
    .min(min)
    .max(LIMITS.priceMax)
    .refine(isMoney, 'must have at most 2 decimals')

export const localizedTextSchema = z.object({
  en: z.string().trim().min(1, 'is required').max(LIMITS.nameMax),
  ar: z.string().trim().min(1, 'is required').max(LIMITS.nameMax).regex(ARABIC_LETTERS, 'must contain Arabic text'),
})

export const partialLocalizedTextSchema = (max: number = LIMITS.descriptionMax) =>
  z.object({
    en: z.string().trim().min(1, 'is required').max(max),
    ar: z
      .string()
      .trim()
      .max(max)
      .refine((v) => v === '' || ARABIC_LETTERS.test(v), 'must contain Arabic text')
      .optional(),
  })

export const imageSchema = z.object({
  url: z.string().trim().regex(/^https:\/\/\S+$/i, 'must be an https URL'),
  publicId: z.string().trim().max(255).optional(),
  alt: z.object({ en: z.string().trim().max(200).optional(), ar: z.string().trim().max(200).optional() }).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
})

/** Phone as entered; the server derives the E.164 form. */
export const phoneInputSchema = z.object({
  dialCode: z.string().trim().regex(/^\+\d{1,4}$/, 'must look like +974'),
  number: z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^\d{4,15}$/, 'must be 4–15 digits')),
})

export const countryCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'must be a 2-letter ISO country code')

export const postalCodeSchema = z.string().trim().regex(/^[A-Za-z0-9 -]{2,12}$/, 'use 2–12 letters, numbers, spaces or dashes')

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(24),
})

/** "true" / "false" query flags. */
export const booleanQuerySchema = z.enum(['true', 'false']).transform((v) => v === 'true')

/** Comma-separated list in a query string ("M,L,XL"). */
export const csvQuerySchema = z
  .string()
  .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
  .pipe(z.array(z.string().max(80)).max(30))

/**
 * Option for cross-field refinements: run them even when a single field already
 * failed, so a request gets every problem in one response. Refinements using it
 * must check value types defensively.
 */
export const ALWAYS_REFINE = { when: (payload: { value: unknown }) => typeof payload.value === 'object' && payload.value !== null } as const

type WithoutDefault<T> = T extends z.ZodDefault<infer Inner> ? Inner : T

/**
 * Partial version of an object schema for PATCH requests, with field defaults
 * removed. Zod 4 applies `.default()` even inside `.partial()`, which would
 * silently reset every field that was not sent (status → draft, lists → []).
 * Fields not sent stay undefined, so the stored values are kept.
 */
export function partialUpdate<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [key, field instanceof z.ZodDefault ? field.unwrap() : field])
  ) as { [K in keyof Shape]: WithoutDefault<Shape[K]> }
  return z.object(shape).partial()
}

/** Refinement for PATCH bodies: at least one field. */
export const NOT_EMPTY = [(v: object) => Object.keys(v).length > 0, 'send at least one field'] as const
