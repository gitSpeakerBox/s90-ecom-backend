import { z } from 'zod'
import { CURRENCY_CODES, SETTING_KEYS, type SettingKey } from '../types/enums.js'
import { countryCodeSchema, moneySchema } from './common.schemas.js'

/**
 * Value shape for each Setting key. The Setting model validates stored values
 * against these, and the admin "update setting" request uses them too.
 * No values are seeded: the store configuration is entered by an admin.
 */

/**
 * Delivery countries and the currency their shipping charge is set in (Admin ›
 * Settings › Shipping & Delivery). A charge is always stored in its country's
 * own currency, so QAR, INR, SAR, OMR and AED amounts are never mixed.
 */
export const SHIPPING_COUNTRIES = {
  QA: { currency: 'QAR', name: { en: 'Qatar', ar: 'قطر' } },
  IN: { currency: 'INR', name: { en: 'India', ar: 'الهند' } },
  SA: { currency: 'SAR', name: { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' } },
  OM: { currency: 'OMR', name: { en: 'Oman', ar: 'عُمان' } },
  AE: { currency: 'AED', name: { en: 'UAE', ar: 'الإمارات' } },
} as const satisfies Record<string, { currency: (typeof CURRENCY_CODES)[number]; name: { en: string; ar: string } }>
export type ShippingCountryCode = keyof typeof SHIPPING_COUNTRIES
export const SHIPPING_COUNTRY_CODES = Object.keys(SHIPPING_COUNTRIES) as ShippingCountryCode[]

/** Store rule: shipping is free from 3 units in the cart. */
export const FREE_SHIPPING_MIN_QUANTITY = 3

export const shippingRateSchema = z
  .object({
    countryCode: z.enum(SHIPPING_COUNTRY_CODES as [ShippingCountryCode, ...ShippingCountryCode[]]),
    currency: z.enum(CURRENCY_CODES),
    /** Shipping charge in `currency` (non-negative, up to 2 decimals). */
    fee: moneySchema(),
  })
  .superRefine((rate, ctx) => {
    const expected = SHIPPING_COUNTRIES[rate.countryCode]?.currency
    if (expected && rate.currency !== expected) {
      ctx.addIssue({ code: 'custom', path: ['currency'], message: `must be ${expected} for ${rate.countryCode}` })
    }
  })

export const shippingSettingSchema = z.object({
  /** One charge per delivery country, in that country's currency. */
  rates: z
    .array(shippingRateSchema)
    .max(SHIPPING_COUNTRY_CODES.length)
    .refine((list) => new Set(list.map((r) => r.countryCode)).size === list.length, 'each country can be listed once'),
  /**
   * Free shipping from this many units in the cart (all lines' quantities
   * added up). 1–2 units pay the country's charge; 3 or more ship free.
   * Replaces the former QAR subtotal threshold, which is no longer used.
   */
  freeShippingMinQuantity: z.number().int().min(1).max(99).default(FREE_SHIPPING_MIN_QUANTITY),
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

/* ───────────── Women's size chart (Admin › Settings › Women's Size Chart) ───────────── */

const chartCell = z.string().trim().max(40)

/**
 * Women's jersey measurement chart: same layout as the men's chart (Label,
 * Length, Width, Weight, Height). Entered by an admin; nothing is pre-filled.
 */
export const womensSizeChartSchema = z.object({
  rows: z
    .array(z.object({ label: z.string().trim().min(1).max(10), length: chartCell, width: chartCell, weight: chartCell, height: chartCell }))
    .max(30)
    .superRefine((rows, ctx) => {
      const seen = new Set<string>()
      rows.forEach((row, i) => {
        const key = row.label.toUpperCase()
        if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [i, 'label'], message: `size "${row.label}" is listed twice` })
        seen.add(key)
      })
    }),
})

export const SETTING_VALUE_SCHEMAS = {
  shipping: shippingSettingSchema,
  currency: currencySettingSchema,
  jersey_options: jerseyOptionsSettingSchema,
  countries: countriesSettingSchema,
  womens_size_chart: womensSizeChartSchema,
} as const satisfies Record<SettingKey, z.ZodType>

export interface SettingValues {
  shipping: z.infer<typeof shippingSettingSchema>
  currency: z.infer<typeof currencySettingSchema>
  jersey_options: z.infer<typeof jerseyOptionsSettingSchema>
  countries: z.infer<typeof countriesSettingSchema>
  womens_size_chart: z.infer<typeof womensSizeChartSchema>
}

/** Admin request body: PUT /settings/:key */
export const updateSettingSchema = z.discriminatedUnion('key', [
  z.object({ key: z.literal('shipping'), value: shippingSettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('currency'), value: currencySettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('jersey_options'), value: jerseyOptionsSettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('countries'), value: countriesSettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('womens_size_chart'), value: womensSizeChartSchema, description: z.string().max(200).optional() }),
])

export const settingKeySchema = z.enum(SETTING_KEYS)
