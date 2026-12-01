import { z } from 'zod'
import { CURRENCY_CODES, SETTING_KEYS, type SettingKey } from '../types/enums.js'
import { countryCodeSchema, moneySchema } from './common.schemas.js'

/**
 * Value shape for each Setting key. The Setting model validates stored values
 * against these, and the admin "update setting" request uses them too.
 * No values are seeded: the store configuration is entered by an admin.
 */

export const shippingSettingSchema = z.object({
  /** Free shipping from this subtotal (QAR, before discount). */
  freeShippingThreshold: moneySchema(),
  /** Flat shipping fee below the threshold (QAR). */
  standardFee: moneySchema(),
})

export const currencySettingSchema = z.object({
  base: z.literal('QAR'),
  /** Multiplier from QAR to each display currency (QAR itself = 1). */
  rates: z.partialRecord(z.enum(CURRENCY_CODES), z.number().positive()),
})

/** Default jersey option prices (products can override them in their customization). */
export const jerseyOptionsSettingSchema = z.object({
  authenticVersionPrice: moneySchema(),
  nameNumberPrice: moneySchema(),
  shortsPrice: moneySchema(),
})

export const countrySettingSchema = z.object({
  code: countryCodeSchema,
  name: z.object({ en: z.string().trim().min(1), ar: z.string().trim().optional() }),
  currency: z.enum(CURRENCY_CODES),
  dialCode: z.string().regex(/^\+\d{1,4}$/),
  /** Allowed national number length, e.g. 8 or [10, 11]. */
  phoneDigits: z.union([z.number().int().min(4).max(15), z.tuple([z.number().int().min(4), z.number().int().max(15)])]),
  deliveryDays: z.object({ min: z.number().int().min(0), max: z.number().int().min(0) }).refine((d) => d.max >= d.min, 'max must be ≥ min'),
  regions: z.array(z.string().trim().min(1).max(80)).max(100),
})

export const countriesSettingSchema = z
  .array(countrySettingSchema)
  .max(250)
  .refine((list) => new Set(list.map((c) => c.code)).size === list.length, 'country codes must be unique')

export const SETTING_VALUE_SCHEMAS = {
  shipping: shippingSettingSchema,
  currency: currencySettingSchema,
  jersey_options: jerseyOptionsSettingSchema,
  countries: countriesSettingSchema,
} as const satisfies Record<SettingKey, z.ZodType>

export interface SettingValues {
  shipping: z.infer<typeof shippingSettingSchema>
  currency: z.infer<typeof currencySettingSchema>
  jersey_options: z.infer<typeof jerseyOptionsSettingSchema>
  countries: z.infer<typeof countriesSettingSchema>
}

/** Admin request body: PUT /settings/:key */
export const updateSettingSchema = z.discriminatedUnion('key', [
  z.object({ key: z.literal('shipping'), value: shippingSettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('currency'), value: currencySettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('jersey_options'), value: jerseyOptionsSettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('countries'), value: countriesSettingSchema, description: z.string().max(200).optional() }),
])

export const settingKeySchema = z.enum(SETTING_KEYS)
