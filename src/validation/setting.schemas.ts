import { z } from 'zod'
import { CURRENCY_CODES, SETTING_KEYS, type SettingKey } from '../types/enums.js'
import { countryCodeSchema, moneySchema } from './common.schemas.js'

/**
 * Value shape for each Setting key. The Setting model validates stored values
 * against these, and the admin "update setting" request uses them too.
 * No values are seeded: the store configuration is entered by an admin.
 */

/**
 * Currencies offered in Admin › Settings › Shipping & Delivery when adding a
 * country. Selecting one pre-fills its symbol, decimals and rate (the same
 * rates the storefront has always used); an admin can also enter any other
 * ISO 4217 currency with its own symbol and rate. Every value is saved with
 * the country, so the saved configuration — not this list — is what the
 * storefront and the server use.
 */
export const KNOWN_CURRENCIES = {
  QAR: { name: 'Qatari Riyal', symbol: 'QAR', exchangeRate: 1, decimals: 2 },
  SAR: { name: 'Saudi Riyal', symbol: 'SAR', exchangeRate: 1.0302, decimals: 2 },
  AED: { name: 'UAE Dirham', symbol: 'AED', exchangeRate: 1.0089, decimals: 2 },
  BHD: { name: 'Bahraini Dinar', symbol: 'BHD', exchangeRate: 0.1033, decimals: 3 },
  OMR: { name: 'Omani Rial', symbol: 'OMR', exchangeRate: 0.1056, decimals: 3 },
  USD: { name: 'US Dollar', symbol: 'USD', exchangeRate: 0.2747, decimals: 2 },
  EUR: { name: 'Euro', symbol: '€', exchangeRate: 0.2544, decimals: 2 },
  GBP: { name: 'British Pound', symbol: 'GBP', exchangeRate: 0.2146, decimals: 2 },
  INR: { name: 'Indian Rupee', symbol: '₹', exchangeRate: 22.8, decimals: 2 },
} as const satisfies Record<(typeof CURRENCY_CODES)[number], { name: string; symbol: string; exchangeRate: number; decimals: number }>

/**
 * The store's original delivery countries. Used only (1) to complete
 * shipping rates saved before countries were configurable (they held just
 * countryCode / currency / fee / deliveryDays) and (2) as the initial rows of
 * the Admin form while the shipping setting has never been saved.
 */
export const LEGACY_SHIPPING_COUNTRIES = {
  QA: { currency: 'QAR', name: { en: 'Qatar', ar: 'قطر' }, dialCode: '+974' },
  IN: { currency: 'INR', name: { en: 'India', ar: 'الهند' }, dialCode: '+91' },
  SA: { currency: 'SAR', name: { en: 'Saudi Arabia', ar: 'المملكة العربية السعودية' }, dialCode: '+966' },
  OM: { currency: 'OMR', name: { en: 'Oman', ar: 'عُمان' }, dialCode: '+968' },
  AE: { currency: 'AED', name: { en: 'UAE', ar: 'الإمارات' }, dialCode: '+971' },
} as const satisfies Record<string, { currency: keyof typeof KNOWN_CURRENCIES; name: { en: string; ar: string }; dialCode: string }>
export type LegacyShippingCountryCode = keyof typeof LEGACY_SHIPPING_COUNTRIES

/** Store rule: shipping is free from 3 units in the cart. */
export const FREE_SHIPPING_MIN_QUANTITY = 3

/** Longest delivery estimate an admin can enter, in days. */
export const DELIVERY_DAYS_MAX = 60

/** Most delivery countries the store can configure. */
export const SHIPPING_COUNTRIES_MAX = 250

const deliveryDayCount = z
  .number({ error: 'Enter a whole number of days.' })
  .int('Enter a whole number of days.')
  .min(1, 'Delivery takes at least 1 day.')
  .max(DELIVERY_DAYS_MAX, `Use ${DELIVERY_DAYS_MAX} days or fewer.`)

/** Estimated delivery time to a country: from `min` to `max` days (equal for an exact number). */
export const deliveryDaysSchema = z
  .object({ min: deliveryDayCount, max: deliveryDayCount })
  .strict()
  .refine((d) => d.min <= d.max, { path: ['max'], message: 'The maximum days must be at least the minimum days.' })

const ARABIC_LETTERS = /\p{Script=Arabic}/u

/** Country and currency fields an admin enters (Add / Edit country). */
const countryConfigFields = {
  name: z
    .object({
      en: z.string({ error: 'Enter the country name in English.' }).trim().min(1, 'Enter the country name in English.').max(60, 'Use 60 characters or fewer.'),
      ar: z
        .string()
        .trim()
        .max(60, 'Use 60 characters or fewer.')
        .refine((v) => v === '' || ARABIC_LETTERS.test(v), 'Use Arabic characters for the Arabic name.')
        .default(''),
    })
    .strict(),
  /** International dialling code for the checkout phone field, e.g. +965 (optional). */
  dialCode: z
    .string()
    .trim()
    .regex(/^\+\d{1,4}$/, 'Use + followed by 1–4 digits, e.g. +965.')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  /** ISO 4217 code of the currency customers in this country see and pay shipping in. */
  currency: z
    .string({ error: 'Enter the currency code.' })
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Use the 3-letter ISO currency code, e.g. KWD.'),
  currencySymbol: z.string({ error: 'Enter the currency symbol.' }).trim().min(1, 'Enter the currency symbol.').max(8, 'Use 8 characters or fewer.'),
  /** How many units of `currency` equal 1 QAR (catalog prices are in QAR). QAR itself is 1. */
  exchangeRate: z
    .number({ error: 'Enter the exchange rate as a number.' })
    .positive('The exchange rate must be greater than 0.')
    .max(1_000_000, 'The exchange rate is too large.'),
  /** Decimal places prices are shown with (e.g. 2 for QAR, 3 for OMR). */
  currencyDecimals: z.number({ error: 'Enter 0–3 decimals.' }).int('Enter 0–3 decimals.').min(0, 'Enter 0–3 decimals.').max(3, 'Enter 0–3 decimals.'),
  /** Shipping charge in `currency` (non-negative, up to 2 decimals). */
  fee: moneySchema(),
  /** Hidden countries stay saved but are not offered to customers (navbar, checkout, shipping). */
  isActive: z.boolean().default(true),
}

/** Fills in the fields shipping rates saved before countries were configurable did not have. */
function completeLegacyRate(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const rate = raw as Record<string, unknown>
  const code = typeof rate.countryCode === 'string' ? rate.countryCode.trim().toUpperCase() : ''
  const legacy = LEGACY_SHIPPING_COUNTRIES[code as LegacyShippingCountryCode]
  const currencyCode = typeof rate.currency === 'string' ? rate.currency.trim().toUpperCase() : ''
  const known = KNOWN_CURRENCIES[currencyCode as keyof typeof KNOWN_CURRENCIES]
  return {
    ...(legacy && rate.name === undefined ? { name: { ...legacy.name } } : {}),
    ...(legacy && rate.dialCode === undefined ? { dialCode: legacy.dialCode } : {}),
    ...(known && rate.currencySymbol === undefined ? { currencySymbol: known.symbol } : {}),
    ...(known && rate.exchangeRate === undefined ? { exchangeRate: known.exchangeRate } : {}),
    ...(known && rate.currencyDecimals === undefined ? { currencyDecimals: known.decimals } : {}),
    ...rate,
  }
}

const qarRateIsOne = (rate: { currency: string; exchangeRate: number }, ctx: z.RefinementCtx) => {
  if (rate.currency === 'QAR' && rate.exchangeRate !== 1) {
    ctx.addIssue({ code: 'custom', path: ['exchangeRate'], message: 'QAR is the catalog currency: its rate is always 1.' })
  }
}

/**
 * One delivery country with its own configuration (Admin › Settings ›
 * Shipping & Delivery): name, flag, currency (code, symbol, rate from QAR,
 * decimals), shipping charge, delivery days and whether customers see it.
 */
export const shippingRateSchema = z.preprocess(
  completeLegacyRate,
  z
    .object({
      countryCode: countryCodeSchema,
      ...countryConfigFields,
      /** flag-icons code; always the ISO code in lower case. */
      flag: z.string().optional(),
      /**
       * Estimated delivery days. Optional so charges saved before this field
       * existed stay valid; the Admin form always sends it.
       */
      deliveryDays: deliveryDaysSchema.optional(),
    })
    .superRefine(qarRateIsOne)
    .transform((rate) => ({ ...rate, flag: rate.countryCode.toLowerCase() }))
)

const countryInputBase = z
  .object({
    countryCode: countryCodeSchema,
    ...countryConfigFields,
    deliveryDays: deliveryDaysSchema,
  })
  .strict()

/** Admin › Add country request body. */
export const shippingCountryInputSchema = countryInputBase.superRefine(qarRateIsOne)
/** Admin › Edit country request body (the country code is fixed once a country exists). */
export const shippingCountryUpdateSchema = countryInputBase.omit({ countryCode: true }).strict().superRefine(qarRateIsOne)

export type ShippingCountryInput = z.infer<typeof shippingCountryInputSchema>
export type ShippingRate = z.infer<typeof shippingRateSchema>

/**
 * Countries sharing a currency must use the same symbol, rate and decimals,
 * so one currency is never shown at two prices.
 */
export function currencyConflicts(rates: readonly Pick<ShippingRate, 'countryCode' | 'currency' | 'currencySymbol' | 'exchangeRate' | 'currencyDecimals'>[]) {
  const issues: { index: number; field: 'currencySymbol' | 'exchangeRate' | 'currencyDecimals'; message: string }[] = []
  const first = new Map<string, (typeof rates)[number]>()
  rates.forEach((r, index) => {
    const other = first.get(r.currency)
    if (!other) {
      first.set(r.currency, r)
      return
    }
    if (other.exchangeRate !== r.exchangeRate) {
      issues.push({ index, field: 'exchangeRate', message: `${r.currency} is already used by ${other.countryCode} at 1 QAR = ${other.exchangeRate} ${r.currency}; use the same rate.` })
    }
    if (other.currencySymbol !== r.currencySymbol) {
      issues.push({ index, field: 'currencySymbol', message: `${r.currency} is already used by ${other.countryCode} with the symbol “${other.currencySymbol}”; use the same symbol.` })
    }
    if (other.currencyDecimals !== r.currencyDecimals) {
      issues.push({ index, field: 'currencyDecimals', message: `${r.currency} is already used by ${other.countryCode} with ${other.currencyDecimals} decimals; use the same.` })
    }
  })
  return issues
}

export const shippingSettingSchema = z.object({
  /** One entry per delivery country, each with its own currency and charge. */
  rates: z
    .array(shippingRateSchema)
    .max(SHIPPING_COUNTRIES_MAX)
    .refine((list) => new Set(list.map((r) => r.countryCode)).size === list.length, 'each country can be listed once')
    .superRefine((list, ctx) => {
      for (const issue of currencyConflicts(list)) {
        ctx.addIssue({ code: 'custom', path: [issue.index, issue.field], message: issue.message })
      }
    }),
  /**
   * Free shipping from this many units in the cart (all lines' quantities
   * added up). 1–2 units pay the country's charge; 3 or more ship free.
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

/**
 * Admin › Settings › International Access. On: the phone-number country
 * lists (login, sign-up, checkout contact) offer every country. Off (also
 * while never saved): only the countries added in Shipping & Delivery.
 * Delivery countries, shipping charges and currencies are not affected.
 */
export const internationalAccessSettingSchema = z.object({ enabled: z.boolean() }).strict()

export const SETTING_VALUE_SCHEMAS = {
  shipping: shippingSettingSchema,
  currency: currencySettingSchema,
  jersey_options: jerseyOptionsSettingSchema,
  countries: countriesSettingSchema,
  international_access: internationalAccessSettingSchema,
} as const satisfies Record<SettingKey, z.ZodType>

export interface SettingValues {
  shipping: z.infer<typeof shippingSettingSchema>
  currency: z.infer<typeof currencySettingSchema>
  jersey_options: z.infer<typeof jerseyOptionsSettingSchema>
  countries: z.infer<typeof countriesSettingSchema>
  international_access: z.infer<typeof internationalAccessSettingSchema>
}

/** Admin request body: PUT /settings/:key */
export const updateSettingSchema = z.discriminatedUnion('key', [
  z.object({ key: z.literal('shipping'), value: shippingSettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('currency'), value: currencySettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('jersey_options'), value: jerseyOptionsSettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('countries'), value: countriesSettingSchema, description: z.string().max(200).optional() }),
  z.object({ key: z.literal('international_access'), value: internationalAccessSettingSchema, description: z.string().max(200).optional() }),
])

export const settingKeySchema = z.enum(SETTING_KEYS)
