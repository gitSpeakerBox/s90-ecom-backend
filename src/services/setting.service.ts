import { Setting } from '../models/setting.model.js'
import { BASE_CURRENCY, type SettingKey } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { roundMoney } from '../utils/money.js'
import {
  FREE_SHIPPING_MIN_QUANTITY,
  KNOWN_CURRENCIES,
  LEGACY_SHIPPING_COUNTRIES,
  SETTING_VALUE_SCHEMAS,
  SHIPPING_COUNTRIES_MAX,
  currencyConflicts,
  type LegacyShippingCountryCode,
  type SettingValues,
  type ShippingCountryInput,
  type ShippingRate,
} from '../validation/setting.schemas.js'

/**
 * Store settings (one MongoDB document per key in the `settings` collection).
 * Values are validated against their key's schema by the Setting model.
 */

export interface StoredSetting<K extends SettingKey> {
  key: K
  /** null until an admin saves the setting. */
  value: SettingValues[K] | null
  updatedAt: string | null
}

export async function getSetting<K extends SettingKey>(key: K): Promise<StoredSetting<K>> {
  const doc = await Setting.findOne({ key }).lean()
  if (!doc) return { key, value: null, updatedAt: null }
  // Parse with the current schema (adds defaults such as freeShippingMinQuantity: 3).
  const parsed = SETTING_VALUE_SCHEMAS[key].safeParse(doc.value)
  return {
    key,
    value: parsed.success ? (parsed.data as SettingValues[K]) : null,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
  }
}

/** Creates or replaces a setting (validated by the model against the key's schema). */
export async function saveSetting<K extends SettingKey>(key: K, value: SettingValues[K], description?: string): Promise<StoredSetting<K>> {
  const doc = (await Setting.findOne({ key })) ?? new Setting({ key })
  doc.value = value
  if (description !== undefined) doc.description = description
  await doc.save()
  return getSetting(key)
}

/* ───────────── Shipping ───────────── */

/**
 * Initial charges for Admin › Settings › Shipping & Delivery, as specified for
 * the store. They are only shown in the Admin form until an admin saves the
 * setting (or adds, edits or deletes a country, which saves the list); checkout
 * uses saved values only.
 */
export const SHIPPING_INITIAL_FEES: Record<LegacyShippingCountryCode, number> = { QA: 40, IN: 30, SA: 25, OM: 25, AE: 30 }

export interface DeliveryDays {
  min: number
  max: number
}

/**
 * Example delivery days pre-filled in the Admin form for a country whose
 * delivery days were never saved. Like the initial charges they are not used
 * by the storefront: customers only see saved values.
 */
export const DELIVERY_DAYS_EXAMPLES: Record<LegacyShippingCountryCode, DeliveryDays> = {
  QA: { min: 3, max: 5 },
  IN: { min: 4, max: 7 },
  SA: { min: 3, max: 6 },
  OM: { min: 3, max: 6 },
  AE: { min: 2, max: 4 },
}

/** The store's original delivery countries, as shown in the Admin form before anything was saved. */
function initialRates(): ShippingRate[] {
  return (Object.keys(LEGACY_SHIPPING_COUNTRIES) as LegacyShippingCountryCode[]).map((code) => {
    const c = LEGACY_SHIPPING_COUNTRIES[code]
    const cur = KNOWN_CURRENCIES[c.currency]
    return {
      countryCode: code,
      flag: code.toLowerCase(),
      name: { ...c.name },
      dialCode: c.dialCode,
      currency: c.currency,
      currencySymbol: cur.symbol,
      exchangeRate: cur.exchangeRate,
      currencyDecimals: cur.decimals,
      fee: SHIPPING_INITIAL_FEES[code],
      isActive: true,
    }
  })
}

export interface ShippingQuote {
  countryCode: string
  currency: string
  /** Charge in `currency` (0 when free shipping applies). */
  fee: number
  /** The configured charge before free shipping. */
  standardFee: number
  freeShipping: boolean
  /** Units in the cart (all lines) and the free-shipping rule they were checked against. */
  totalQuantity: number
  freeShippingMinQuantity: number
  /** Saved estimated delivery days for the country, or null when none are saved. */
  deliveryDays: DeliveryDays | null
}

export type ShippingResult = { ok: true; shipping: ShippingQuote } | { ok: false; code: 'SHIPPING_UNAVAILABLE'; message: string }

/**
 * Server-side shipping charge for the delivery country, from the saved setting
 * (in that country's currency). Hidden (inactive) countries are not shipped to.
 * Quantity rule: with fewer than `freeShippingMinQuantity` (3) units in the
 * whole cart the country's charge applies; from 3 units shipping is free.
 */
export async function shippingFor(countryCode: string, totalQuantity: number): Promise<ShippingResult> {
  const { value } = await getSetting('shipping')
  const rate = value?.rates.find((r) => r.countryCode === countryCode.toUpperCase() && r.isActive)
  if (!rate) return { ok: false, code: 'SHIPPING_UNAVAILABLE', message: 'Shipping to this country is not available.' }
  const minQuantity = value?.freeShippingMinQuantity ?? FREE_SHIPPING_MIN_QUANTITY
  const units = Math.max(0, Math.floor(totalQuantity))
  const freeShipping = units >= minQuantity
  return {
    ok: true,
    shipping: {
      countryCode: rate.countryCode,
      currency: rate.currency,
      fee: freeShipping ? 0 : rate.fee,
      standardFee: rate.fee,
      freeShipping,
      totalQuantity: units,
      freeShippingMinQuantity: minQuantity,
      deliveryDays: rate.deliveryDays ?? null,
    },
  }
}

/** Shipping and display currency of an order, from one read of the saved shipping settings. */
export interface OrderShipping {
  /** Shipping charge in QAR (the order's currency); 0 when free shipping applies. */
  fee: number
  /** Currency the customer sees for this delivery country (never chosen by the browser). */
  displayCurrency: string
  /** Units of `displayCurrency` per 1 QAR at the time of the order. */
  exchangeRate: number
}

/** Qatar is the store's home country: its customers always see QAR. */
const HOME_COUNTRY = 'QA'

/**
 * Shipping for an order (checkout and Admin › Manual Order) from the saved
 * Admin › Settings › Shipping & Delivery charges — the same rule as the checkout
 * quote (shippingFor) — converted to QAR, plus the delivery country's currency.
 * The display currency comes from the shipping country only: Qatar is always QAR.
 */
export async function shippingForOrder(countryCode: string, totalQuantity: number): Promise<OrderShipping> {
  const code = countryCode.toUpperCase()
  const { value } = await getSetting('shipping')
  const rate = value?.rates.find((r) => r.countryCode === code && r.isActive)
  if (!rate) throw new AppError(422, 'SHIPPING_UNAVAILABLE', 'Shipping to this country is not available. Enable it in Settings › Shipping & Delivery.')
  const minQuantity = value?.freeShippingMinQuantity ?? FREE_SHIPPING_MIN_QUANTITY
  const inBase = rate.currency === BASE_CURRENCY || !(rate.exchangeRate > 0)
  // exchangeRate = units of the country's currency per 1 QAR.
  const fee = totalQuantity >= minQuantity ? 0 : roundMoney(inBase ? rate.fee : rate.fee / rate.exchangeRate)
  if (code === HOME_COUNTRY || inBase) return { fee, displayCurrency: BASE_CURRENCY, exchangeRate: 1 }
  return { fee, displayCurrency: rate.currency, exchangeRate: rate.exchangeRate }
}

/** Currencies offered in the Admin form (selecting one pre-fills its symbol, rate and decimals). */
export function knownCurrencies() {
  return (Object.keys(KNOWN_CURRENCIES) as (keyof typeof KNOWN_CURRENCIES)[]).map((code) => ({ code, ...KNOWN_CURRENCIES[code] }))
}

/** Admin form rows: every configured delivery country (the initial ones while nothing is saved). */
export async function adminShippingSettings() {
  const stored = await getSetting('shipping')
  const rates = stored.value?.rates ?? initialRates()
  const rows = rates.map((r) => {
    const example = DELIVERY_DAYS_EXAMPLES[r.countryCode as LegacyShippingCountryCode]
    return {
      ...r,
      /** False while the charge is the initial value (not saved yet). */
      saved: stored.value !== null,
      deliveryDays: r.deliveryDays ?? example ?? null,
      /** False while the delivery days are example values (or missing). */
      deliveryDaysSaved: Boolean(r.deliveryDays),
    }
  })
  return {
    saved: stored.value !== null,
    updatedAt: stored.updatedAt,
    freeShippingMinQuantity: stored.value?.freeShippingMinQuantity ?? FREE_SHIPPING_MIN_QUANTITY,
    rates: rows,
    currencies: knownCurrencies(),
  }
}

/** A country as the storefront needs it (navbar, currency, checkout), without its charge. */
export interface StorefrontCountry {
  code: string
  name: { en: string; ar: string }
  flag: string
  dialCode?: string
  currency: { code: string; symbol: string; exchangeRate: number; decimals: number }
}

/**
 * GET /api/settings/shipping/countries — the countries customers can choose
 * (navbar, checkout): every active country the admin configured. Until the
 * shipping setting is saved for the first time these are the store's
 * original countries (shipping stays unavailable until charges are saved).
 * `internationalAccess` (Admin › Settings › International Access, off until
 * saved) tells the storefront to offer every country in the phone fields.
 */
export async function storefrontCountries(): Promise<{ configured: boolean; internationalAccess: boolean; countries: StorefrontCountry[] }> {
  const [stored, access] = await Promise.all([getSetting('shipping'), getSetting('international_access')])
  const rates = stored.value?.rates ?? initialRates()
  return {
    configured: stored.value !== null,
    internationalAccess: access.value?.enabled ?? false,
    countries: rates
      .filter((r) => r.isActive)
      .map((r) => ({
        code: r.countryCode,
        name: { en: r.name.en, ar: r.name.ar ?? '' },
        flag: r.flag,
        ...(r.dialCode ? { dialCode: r.dialCode } : {}),
        currency: { code: r.currency, symbol: r.currencySymbol, exchangeRate: r.exchangeRate, decimals: r.currencyDecimals },
      })),
  }
}

/* ───────────── Add / edit / delete a delivery country ───────────── */

/** The saved list to change: the saved setting, or the initial countries on the first change. */
async function currentShipping(): Promise<SettingValues['shipping']> {
  const stored = await getSetting('shipping')
  if (stored.value) return stored.value
  // Nothing saved yet: the first change saves the initial countries shown in the
  // Admin form together with it (example delivery days included, as shown there).
  return {
    rates: initialRates().map((r) => ({ ...r, deliveryDays: DELIVERY_DAYS_EXAMPLES[r.countryCode as LegacyShippingCountryCode] })),
    freeShippingMinQuantity: FREE_SHIPPING_MIN_QUANTITY,
  }
}

/** Rejects a list where one currency would have two different rates, symbols or decimals. */
function assertNoCurrencyConflict(rates: ShippingRate[], changedCode: string) {
  const conflict = currencyConflicts(
    // The changed country last, so the message names the country it conflicts with.
    [...rates.filter((r) => r.countryCode !== changedCode), ...rates.filter((r) => r.countryCode === changedCode)]
  ).find(Boolean)
  if (conflict) {
    throw new AppError(409, 'CURRENCY_CONFLICT', conflict.message, [{ path: conflict.field, message: conflict.message }])
  }
}

async function saveRates(value: SettingValues['shipping']) {
  await saveSetting('shipping', value)
  return adminShippingSettings()
}

function toRate(input: Omit<ShippingCountryInput, 'countryCode'>, countryCode: string): ShippingRate {
  return {
    countryCode,
    flag: countryCode.toLowerCase(),
    name: { en: input.name.en, ar: input.name.ar ?? '' },
    ...(input.dialCode ? { dialCode: input.dialCode } : {}),
    currency: input.currency,
    currencySymbol: input.currencySymbol,
    exchangeRate: input.exchangeRate,
    currencyDecimals: input.currencyDecimals,
    fee: input.fee,
    deliveryDays: input.deliveryDays,
    isActive: input.isActive,
  }
}

function assertKeepsAnActiveCountry(rates: ShippingRate[]) {
  if (!rates.some((r) => r.isActive)) {
    throw new AppError(409, 'LAST_ACTIVE_COUNTRY', 'At least one country must stay active: customers need a country to shop in.')
  }
}

export async function addShippingCountry(input: ShippingCountryInput) {
  const current = await currentShipping()
  if (current.rates.some((r) => r.countryCode === input.countryCode)) {
    const existing = current.rates.find((r) => r.countryCode === input.countryCode)
    throw new AppError(409, 'COUNTRY_EXISTS', `${existing?.name.en ?? input.countryCode} (${input.countryCode}) is already in the list. Edit it instead.`, [
      { path: 'countryCode', message: 'This country is already in the list.' },
    ])
  }
  if (current.rates.length >= SHIPPING_COUNTRIES_MAX) throw AppError.badRequest(`Up to ${SHIPPING_COUNTRIES_MAX} countries can be configured.`)
  const rates = [...current.rates, toRate(input, input.countryCode)]
  assertNoCurrencyConflict(rates, input.countryCode)
  assertKeepsAnActiveCountry(rates)
  return saveRates({ ...current, rates })
}

export async function updateShippingCountry(countryCode: string, input: Omit<ShippingCountryInput, 'countryCode'>) {
  const code = countryCode.toUpperCase()
  const current = await currentShipping()
  if (!current.rates.some((r) => r.countryCode === code)) throw AppError.notFound(`No delivery country with the code ${code}.`)
  const rates = current.rates.map((r) => (r.countryCode === code ? toRate(input, code) : r))
  assertNoCurrencyConflict(rates, code)
  assertKeepsAnActiveCountry(rates)
  return saveRates({ ...current, rates })
}

export async function deleteShippingCountry(countryCode: string) {
  const code = countryCode.toUpperCase()
  const current = await currentShipping()
  if (!current.rates.some((r) => r.countryCode === code)) throw AppError.notFound(`No delivery country with the code ${code}.`)
  const rates = current.rates.filter((r) => r.countryCode !== code)
  assertKeepsAnActiveCountry(rates)
  return saveRates({ ...current, rates })
}
