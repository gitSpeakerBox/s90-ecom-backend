import { Schema, type SchemaTypeOptions } from 'mongoose'
import type { ImageAsset, LocalizedText, PartialLocalizedText, PhoneNumber } from '../types/common.js'
import { LIMITS } from '../types/enums.js'
import { isMoney } from '../utils/money.js'

/** Reusable sub-schemas, validators and options shared by the models. */

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const SKU_PATTERN = /^[A-Z0-9][A-Z0-9._-]*$/
const ARABIC_LETTERS = /\p{Script=Arabic}/u
const HTTPS_URL = /^https:\/\/\S+$/i
/** Internal storefront path ("/collection/club-jerseys", "#catalog-grid") or https URL. */
export const LINK_PATTERN = /^(\/[^\s]*|#[\w-]+|https:\/\/\S+)$/i

/** Common options for every schema: timestamps, no `__v` field, strict. */
export const baseSchemaOptions = {
  timestamps: true,
  versionKey: false as const,
  strict: 'throw' as const,
}

/** Money field in QAR: non-negative, max two decimals, below the price ceiling. */
export function moneyField(required: boolean, min = 0): SchemaTypeOptions<number> {
  return {
    type: Number,
    required,
    min,
    max: LIMITS.priceMax,
    validate: { validator: (v: number | undefined) => v === undefined || v === null || isMoney(v), message: 'must be an amount with at most 2 decimals' },
  }
}

export const localizedTextSchema = new Schema<LocalizedText>(
  {
    en: { type: String, required: true, trim: true, maxlength: LIMITS.nameMax },
    ar: {
      type: String,
      required: true,
      trim: true,
      maxlength: LIMITS.nameMax,
      validate: { validator: (v: string) => ARABIC_LETTERS.test(v), message: 'must contain Arabic text' },
    },
  },
  { _id: false }
)

/** Long text (descriptions) where the Arabic version is optional. */
export const partialLocalizedTextSchema = (maxlength: number = LIMITS.descriptionMax) =>
  new Schema<PartialLocalizedText>(
    {
      en: { type: String, required: true, trim: true, maxlength },
      ar: {
        type: String,
        trim: true,
        maxlength,
        validate: { validator: (v: string | undefined) => !v || ARABIC_LETTERS.test(v), message: 'must contain Arabic text' },
      },
    },
    { _id: false }
  )

export const imageSchema = new Schema<ImageAsset>(
  {
    url: { type: String, required: true, trim: true, match: [HTTPS_URL, 'must be an https URL'] },
    publicId: { type: String, trim: true },
    alt: {
      type: new Schema({ en: { type: String, trim: true, maxlength: 200 }, ar: { type: String, trim: true, maxlength: 200 } }, { _id: false }),
    },
    width: { type: Number, min: 1 },
    height: { type: Number, min: 1 },
  },
  { _id: false }
)

export const phoneSchema = new Schema<PhoneNumber>(
  {
    dialCode: { type: String, required: true, match: [/^\+\d{1,4}$/, 'must look like +974'] },
    number: { type: String, required: true, match: [/^\d{4,15}$/, 'must be 4–15 digits'] },
    e164: { type: String, required: true, match: [/^\+\d{6,18}$/, 'must be in E.164 format'] },
  },
  { _id: false }
)

/** Keeps `e164` consistent with dialCode + number (set by the models' pre-validate hooks). */
export function toE164(phone: { dialCode: string; number: string }): string {
  return `${phone.dialCode}${phone.number}`
}
