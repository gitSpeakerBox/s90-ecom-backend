import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { BadgeDoc } from '../types/documents.js'
import { BADGE_STYLES, BADGE_TYPES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, imageSchema, localizedTextSchema, moneyField } from './shared.js'

/**
 * Badge — normal badges (labels / patches) and sponsor badges (logos) in one
 * collection, distinguished by `type`. Products reference badges by ID
 * (Product.badgeIds); orders keep a snapshot of the selected badges.
 */
export const badgeSchema = new Schema<BadgeDoc>(
  {
    type: { type: String, required: true, enum: BADGE_TYPES },
    name: { type: localizedTextSchema, required: true },
    image: { type: imageSchema },
    price: { ...moneyField(true), default: 0 },
    style: { type: String, required: true, enum: BADGE_STYLES, default: 'light' },
    isActive: { type: Boolean, required: true, default: true },
  },
  baseSchemaOptions
)

badgeSchema.pre('validate', function () {
  if (this.type === 'sponsor' && !this.image?.url) this.invalidate('image', 'a sponsor badge needs a logo image')
})

// Badge names are unique (case-insensitive) across both types.
badgeSchema.index({ 'name.en': 1 }, { unique: true, name: 'name_en_unique', collation: { locale: 'en', strength: 2 } })
badgeSchema.index({ type: 1, isActive: 1 }, { name: 'type_active' })

badgeSchema.plugin(toJSONPlugin)

export type BadgeDocument = HydratedDocument<BadgeDoc>
export const Badge: Model<BadgeDoc> = model<BadgeDoc>('Badge', badgeSchema)
