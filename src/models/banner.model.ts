import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { BannerContentDoc, BannerDoc } from '../types/documents.js'
import { BANNER_KINDS, BANNER_PLACEMENTS, heroRuleOf, PLACEMENTS_BY_KIND } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, imageSchema, LINK_PATTERN, partialLocalizedTextSchema } from './shared.js'

/**
 * Banner — hero banners (full-width sliders) and sub banners (category strips
 * and cards). A banner links to a category (preferred) or to a path / URL.
 * Home hero banners (`home-*`) need neither: their placement stores the product
 * type they represent, and they open that type's page.
 */

const contentSchema = new Schema<BannerContentDoc>(
  {
    eyebrow: { type: partialLocalizedTextSchema(80) },
    title: { type: partialLocalizedTextSchema(160) },
    text: { type: partialLocalizedTextSchema(400) },
    buttonLabel: { type: partialLocalizedTextSchema(40) },
  },
  { _id: false }
)

export const bannerSchema = new Schema<BannerDoc>(
  {
    kind: { type: String, required: true, enum: BANNER_KINDS },
    placement: { type: String, required: true, enum: BANNER_PLACEMENTS },
    image: { type: imageSchema, required: true },
    content: { type: contentSchema, default: () => ({}) },
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    link: { type: String, trim: true, maxlength: 500, match: [LINK_PATTERN, 'must be a path like /jerseys or an https URL'] },
    displayOrder: { type: Number, required: true, default: 0, min: 0, validate: { validator: Number.isInteger, message: 'must be a whole number' } },
    isActive: { type: Boolean, required: true, default: true },
  },
  baseSchemaOptions
)

bannerSchema.pre('validate', function () {
  if (this.kind && this.placement && !PLACEMENTS_BY_KIND[this.kind].includes(this.placement)) {
    this.invalidate('placement', `"${this.placement}" is not a ${this.kind} banner placement (${PLACEMENTS_BY_KIND[this.kind].join(', ')})`)
  }
  // Category / product-type checks of hero banners are made by the banner service
  // (on create and when the placement or category changes), so existing records stay valid.
  const homeHero = this.kind === 'hero' && heroRuleOf(this.placement)?.section === 'home'
  if (!homeHero && !this.categoryId && !this.link) this.invalidate('link', 'a banner needs a category or a link')
})

// Storefront query: active banners of a placement in display order.
bannerSchema.index({ placement: 1, isActive: 1, displayOrder: 1 }, { name: 'placement_order' })
bannerSchema.index({ kind: 1 }, { name: 'kind' })
bannerSchema.index({ categoryId: 1 }, { name: 'category', partialFilterExpression: { categoryId: { $type: 'objectId' } } })

bannerSchema.plugin(toJSONPlugin)

export type BannerDocument = HydratedDocument<BannerDoc>
export const Banner: Model<BannerDoc> = model<BannerDoc>('Banner', bannerSchema)
