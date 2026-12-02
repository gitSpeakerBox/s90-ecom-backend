import { z } from 'zod'
import { USER_ROLES, USER_STATUSES } from '../types/enums.js'
import { NOT_EMPTY, countryCodeSchema, emailSchema, objectIdSchema, paginationQuerySchema, partialUpdate, phoneInputSchema, postalCodeSchema } from './common.schemas.js'

/** User, Address and Wishlist requests, and sign-up / sign-in. */

/**
 * Customer password rules for sign-up / reset — the same rules the storefront
 * forms show (min. 8 characters, a letter and a number). Hashed server-side
 * with Argon2id; never stored as text. Staff/admin passwords are stricter
 * (see scripts/createAdmin.ts).
 */
export const passwordSchema = z
  .string()
  .min(8, 'must be at least 8 characters')
  .max(128, 'must be at most 128 characters')
  .regex(/\p{L}/u, 'must contain a letter')
  .regex(/\d/, 'must contain a number')

/** Customer order history: GET /account/orders. */
export const accountOrderListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export const registerSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().max(80).optional(),
  email: emailSchema,
  phone: phoneInputSchema.optional(),
  password: passwordSchema,
})

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'is required').max(128),
})

export const updateProfileSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().max(80),
    phone: phoneInputSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field')

/** Admin › Users: roles and block / unblock. */
export const adminUpdateUserSchema = z
  .object({
    roles: z.array(z.enum(USER_ROLES)).min(1).refine((r) => new Set(r).size === r.length, 'contains duplicates'),
    status: z.enum(USER_STATUSES),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field')

export const userListQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(100).optional(),
  role: z.enum(USER_ROLES).optional(),
  status: z.enum(USER_STATUSES).optional(),
})

/* ───────────── Address ───────────── */

const addressFields = z.object({
  label: z.string().trim().max(40).optional(),
  fullName: z.string().trim().min(2).max(120),
  phone: phoneInputSchema,
  countryCode: countryCodeSchema,
  region: z.string().trim().max(80).optional(),
  city: z.string().trim().min(1).max(80),
  street: z.string().trim().min(3).max(250),
  postalCode: postalCodeSchema.optional(),
  isDefault: z.boolean().default(false),
})

export const addressInputSchema = addressFields
export const createAddressSchema = addressFields
export const updateAddressSchema = partialUpdate(addressFields).refine(...NOT_EMPTY)

/* ───────────── Wishlist ───────────── */

export const wishlistItemSchema = z.object({ productId: objectIdSchema })
