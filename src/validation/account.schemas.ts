import { z } from 'zod'
import { USER_ROLES, USER_STATUSES } from '../types/enums.js'
import { countryCodeSchema, emailSchema, objectIdSchema, paginationQuerySchema, phoneInputSchema, postalCodeSchema } from './common.schemas.js'

/** User, Address and Wishlist requests. Authentication endpoints are not implemented yet. */

/** Password rules for sign-up / reset (hashed server-side; never stored as text). */
export const passwordSchema = z
  .string()
  .min(8, 'must be at least 8 characters')
  .max(128, 'must be at most 128 characters')
  .regex(/[a-z]/, 'must contain a lowercase letter')
  .regex(/[A-Z]/, 'must contain an uppercase letter')
  .regex(/\d/, 'must contain a number')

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
export const updateAddressSchema = addressFields.partial().refine((v) => Object.keys(v).length > 0, 'send at least one field')

/* ───────────── Wishlist ───────────── */

export const wishlistItemSchema = z.object({ productId: objectIdSchema })
