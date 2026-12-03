import { Setting } from '../models/setting.model.js'
import type { SettingKey } from '../types/enums.js'
import { FREE_SHIPPING_MIN_QUANTITY, SETTING_VALUE_SCHEMAS, SHIPPING_COUNTRIES, type SettingValues, type ShippingCountryCode } from '../validation/setting.schemas.js'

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
 * setting; checkout uses saved values only.
 */
export const SHIPPING_INITIAL_FEES: Record<ShippingCountryCode, number> = { QA: 40, IN: 30, SA: 25, OM: 25, AE: 30 }

export interface DeliveryDays {
  min: number
  max: number
}

/**
 * Example delivery days pre-filled in the Admin form for a country whose
 * delivery days were never saved. Like the initial charges they are not used
 * by the storefront: customers only see saved values.
 */
export const DELIVERY_DAYS_EXAMPLES: Record<ShippingCountryCode, DeliveryDays> = {
  QA: { min: 3, max: 5 },
  IN: { min: 4, max: 7 },
  SA: { min: 3, max: 6 },
  OM: { min: 3, max: 6 },
  AE: { min: 2, max: 4 },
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
 * (in that country's currency). Quantity rule: with fewer than
 * `freeShippingMinQuantity` (3) units in the whole cart the country's charge
 * applies; from 3 units shipping is free.
 */
export async function shippingFor(countryCode: string, totalQuantity: number): Promise<ShippingResult> {
  const { value } = await getSetting('shipping')
  const rate = value?.rates.find((r) => r.countryCode === countryCode.toUpperCase())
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

/** Admin form rows: every delivery country with its saved charge (or the initial charge while unsaved). */
export async function adminShippingSettings() {
  const stored = await getSetting('shipping')
  const rows = (Object.keys(SHIPPING_COUNTRIES) as ShippingCountryCode[]).map((code) => {
    const saved = stored.value?.rates.find((r) => r.countryCode === code)
    return {
      countryCode: code,
      name: SHIPPING_COUNTRIES[code].name,
      currency: SHIPPING_COUNTRIES[code].currency,
      fee: saved ? saved.fee : SHIPPING_INITIAL_FEES[code],
      saved: Boolean(saved),
      deliveryDays: saved?.deliveryDays ?? DELIVERY_DAYS_EXAMPLES[code],
      /** False while the delivery days are the example values (not saved yet). */
      deliveryDaysSaved: Boolean(saved?.deliveryDays),
    }
  })
  return { saved: stored.value !== null, updatedAt: stored.updatedAt, freeShippingMinQuantity: stored.value?.freeShippingMinQuantity ?? FREE_SHIPPING_MIN_QUANTITY, rates: rows }
}
