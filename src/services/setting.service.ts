import { Setting } from '../models/setting.model.js'
import type { SettingKey } from '../types/enums.js'
import { SETTING_VALUE_SCHEMAS, SHIPPING_COUNTRIES, type SettingValues, type ShippingCountryCode } from '../validation/setting.schemas.js'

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
  // Parse with the current schema (adds defaults such as freeShippingThreshold: null).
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

export interface ShippingQuote {
  countryCode: string
  currency: string
  /** Charge in `currency` (0 when free shipping applies). */
  fee: number
  /** The configured charge before free shipping. */
  standardFee: number
  freeShipping: boolean
}

export type ShippingResult = { ok: true; shipping: ShippingQuote } | { ok: false; code: 'SHIPPING_UNAVAILABLE'; message: string }

/**
 * Server-side shipping charge for a delivery country, from the saved setting.
 * Free shipping applies only when a threshold (QAR, subtotal before discount) is configured.
 */
export async function shippingFor(countryCode: string, subtotalQar: number): Promise<ShippingResult> {
  const { value } = await getSetting('shipping')
  const rate = value?.rates.find((r) => r.countryCode === countryCode.toUpperCase())
  if (!rate) return { ok: false, code: 'SHIPPING_UNAVAILABLE', message: 'Shipping to this country is not available.' }
  const threshold = value?.freeShippingThreshold ?? null
  const freeShipping = threshold !== null && subtotalQar >= threshold
  return { ok: true, shipping: { countryCode: rate.countryCode, currency: rate.currency, fee: freeShipping ? 0 : rate.fee, standardFee: rate.fee, freeShipping } }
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
    }
  })
  return { saved: stored.value !== null, updatedAt: stored.updatedAt, freeShippingThreshold: stored.value?.freeShippingThreshold ?? null, rates: rows }
}
