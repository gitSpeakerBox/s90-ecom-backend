import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { PricedOption, ProductAttributesDoc, ProductCustomizationDoc, ProductDoc, ProductVariantDoc, ToggleOption } from '../types/documents.js'
import { BASE_CURRENCY, JERSEY_SIZE_TYPES, LIMITS, PRODUCT_GENDERS, PRODUCT_STATUSES, PRODUCT_TYPES, sizeProblem } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import {
  baseSchemaOptions,
  imageSchema,
  localizedTextSchema,
  moneyField,
  partialLocalizedTextSchema,
  SKU_PATTERN,
  SLUG_PATTERN,
} from './shared.js'

/**
 * Product — jerseys and shoes in one collection.
 * Stock is unlimited: variants only carry `isAvailable` (an admin switch), no quantities.
 */

const variantSchema = new Schema<ProductVariantDoc>(
  {
    size: { type: String, required: true, trim: true },
    sku: { type: String, trim: true, uppercase: true, maxlength: LIMITS.skuMax, match: [SKU_PATTERN, 'is not a valid SKU'] },
    isAvailable: { type: Boolean, required: true, default: true },
    chestInches: { type: String, trim: true, maxlength: 40 },
    sizeUs: { type: Number, min: 0, max: 30 },
    sizeUk: { type: Number, min: 0, max: 30 },
    width: { type: String, trim: true, maxlength: 40 },
  },
  { _id: false }
)

const pricedOptionSchema = new Schema<PricedOption>(
  {
    enabled: { type: Boolean, required: true, default: false },
    price: { ...moneyField(true), default: 0 },
  },
  { _id: false }
)

const toggleOptionSchema = new Schema<ToggleOption>({ enabled: { type: Boolean, required: true, default: true } }, { _id: false })

/** Jersey options. Missing sub-documents (products saved earlier) get these defaults when loaded. */
const customizationSchema = new Schema<ProductCustomizationDoc>(
  {
    nameNumber: { type: pricedOptionSchema, default: () => ({ enabled: false, price: 0 }) },
    // Stadium: sold at the product price. New products get an explicit value from the
    // create request (off by default); this default only fills products saved before
    // the setting existed, which keep offering Stadium as they always did.
    stadium: { type: toggleOptionSchema, default: () => ({ enabled: true }) },
    authenticVersion: { type: pricedOptionSchema, default: () => ({ enabled: false, price: 0 }) },
    shorts: { type: pricedOptionSchema, default: () => ({ enabled: false, price: 0 }) },
    track: { type: pricedOptionSchema, default: () => ({ enabled: false, price: 0 }) },
  },
  { _id: false }
)

const attributesSchema = new Schema<ProductAttributesDoc>(
  {
    material: { type: String, trim: true, maxlength: 200 },
    color: { type: String, trim: true, maxlength: 80 },
    colorFamily: { type: String, trim: true, lowercase: true, maxlength: 40 },
    colorHex: { type: String, trim: true, match: [/^#[0-9a-f]{6}$/i, 'must be a hex colour like #1a2b3c'] },
    fit: { type: String, trim: true, maxlength: 80 },
    upperMaterial: { type: String, trim: true, maxlength: 120 },
    liningMaterial: { type: String, trim: true, maxlength: 120 },
    soleMaterial: { type: String, trim: true, maxlength: 120 },
    closureType: { type: String, trim: true, maxlength: 80 },
  },
  { _id: false }
)

export const productSchema = new Schema<ProductDoc>(
  {
    type: { type: String, required: true, enum: PRODUCT_TYPES, immutable: false },
    status: { type: String, required: true, enum: PRODUCT_STATUSES, default: 'draft' },
    // Jerseys: men's / women's / kids' sizes. Shoes and clothes have none.
    sizeType: { type: String, enum: [...JERSEY_SIZE_TYPES, null], default: undefined },
    // Shoes: men's / women's / kids' (optional). Jerseys use sizeType; clothes have none.
    gender: { type: String, enum: [...PRODUCT_GENDERS, null], default: undefined },
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: LIMITS.slugMax,
      match: [SLUG_PATTERN, 'must be lowercase words separated by hyphens'],
    },
    sku: { type: String, required: true, trim: true, uppercase: true, maxlength: LIMITS.skuMax, match: [SKU_PATTERN, 'is not a valid SKU'] },
    name: { type: localizedTextSchema, required: true },
    description: { type: partialLocalizedTextSchema() },
    features: { type: [partialLocalizedTextSchema(300)], default: [] },
    brand: { type: String, trim: true, maxlength: 120 },
    team: { type: String, trim: true, maxlength: 120 },
    categoryIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Category' }], default: [] },
    badgeIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Badge' }], default: [] },
    images: {
      type: [imageSchema],
      default: [],
      validate: { validator: (v: unknown[]) => v.length <= LIMITS.imagesPerProduct, message: `at most ${LIMITS.imagesPerProduct} images` },
    },
    variants: {
      type: [variantSchema],
      default: [],
      validate: { validator: (v: unknown[]) => v.length <= LIMITS.variantsPerProduct, message: `at most ${LIMITS.variantsPerProduct} variants` },
    },
    price: { ...moneyField(true, 0.01) },
    originalPrice: { ...moneyField(false, 0.01) },
    // Only QAR is allowed (single-value enum). Not `immutable`: with a default and strict 'throw',
    // Mongoose 9 then rejects every save of a loaded document.
    currency: { type: String, required: true, enum: [BASE_CURRENCY], default: BASE_CURRENCY },
    attributes: { type: attributesSchema, default: () => ({}) },
    customization: { type: customizationSchema, default: () => ({}) },
    isFeatured: { type: Boolean, required: true, default: false },
  },
  baseSchemaOptions
)

/** Jersey options that add a price when enabled. */
export const PAID_OPTIONS = ['nameNumber', 'authenticVersion', 'shorts', 'track'] as const

/** Cross-field rules that a single field validator cannot express. */
productSchema.pre('validate', function () {
  const p = this
  // Size types are for jerseys only.
  if ((p.type === 'shoe' || p.type === 'clothes') && p.sizeType) p.sizeType = undefined
  // A separate gender is for shoes only.
  if ((p.type === 'jersey' || p.type === 'clothes') && p.gender) p.gender = undefined
  // Sizes must belong to the product type (and jersey size type) and appear once.
  const seen = new Set<string>()
  p.variants.forEach((v, i) => {
    const problem = sizeProblem(p.type, p.sizeType, v.size)
    if (problem) p.invalidate(`variants.${i}.size`, problem)
    if (seen.has(v.size)) p.invalidate(`variants.${i}.size`, `size "${v.size}" is listed twice`)
    seen.add(v.size)
  })
  // "Was" price only when higher than the selling price.
  if (p.originalPrice !== undefined && p.originalPrice !== null && p.originalPrice <= p.price) {
    p.invalidate('originalPrice', 'must be higher than price')
  }
  // Paid options: jerseys only (never shoes or clothes), and an enabled option needs a price.
  for (const key of PAID_OPTIONS) {
    const option = p.customization?.[key]
    if (!option?.enabled) continue
    if (p.type === 'shoe' || p.type === 'clothes') p.invalidate(`customization.${key}.enabled`, 'is only available for jerseys')
    else if (p.type === 'jersey' && !(option.price > 0)) p.invalidate(`customization.${key}.price`, 'must be greater than 0 when the option is enabled')
  }
  // A product on sale needs at least one image and one available size.
  if (p.status === 'active') {
    if (p.images.length === 0) p.invalidate('images', 'an active product needs at least one image')
    if (!p.variants.some((v) => v.isAvailable)) p.invalidate('variants', 'an active product needs at least one available size')
  }
  // Category and badge references listed once.
  if (new Set(p.categoryIds.map(String)).size !== p.categoryIds.length) p.invalidate('categoryIds', 'contains duplicates')
  if (new Set(p.badgeIds.map(String)).size !== p.badgeIds.length) p.invalidate('badgeIds', 'contains duplicates')
})

productSchema.index({ slug: 1 }, { unique: true, name: 'slug_unique' })
productSchema.index({ sku: 1 }, { unique: true, name: 'sku_unique' })
productSchema.index(
  { 'variants.sku': 1 },
  { unique: true, name: 'variant_sku_unique', partialFilterExpression: { 'variants.sku': { $type: 'string' } } }
)
// Listing / filtering: type + status first (storefront always filters active products of one type).
productSchema.index({ type: 1, status: 1, createdAt: -1 }, { name: 'type_status_newest' })
productSchema.index({ type: 1, status: 1, price: 1 }, { name: 'type_status_price' })
productSchema.index({ categoryIds: 1, status: 1, price: 1 }, { name: 'category_status_price' })
productSchema.index({ status: 1, isFeatured: 1, createdAt: -1 }, { name: 'featured' })
productSchema.index({ badgeIds: 1 }, { name: 'badges' })
// Search over both languages, team and brand.
productSchema.index(
  { 'name.en': 'text', 'name.ar': 'text', team: 'text', brand: 'text' },
  { name: 'product_text', weights: { 'name.en': 10, 'name.ar': 10, team: 5, brand: 3 }, default_language: 'none' }
)

productSchema.plugin(toJSONPlugin)

export type ProductDocument = HydratedDocument<ProductDoc>
export const Product: Model<ProductDoc> = model<ProductDoc>('Product', productSchema)
