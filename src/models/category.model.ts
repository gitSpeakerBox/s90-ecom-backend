import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { CategoryDoc } from '../types/documents.js'
import { LIMITS, PRODUCT_TYPES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, imageSchema, localizedTextSchema, SLUG_PATTERN } from './shared.js'

/**
 * Category — ONE collection for jerseys and shoes (the frontend's "collections"
 * and "categories" are the same concept). Products reference categories by ID
 * (Product.categoryIds); optional `parentId` allows sub-categories later.
 */
export const categorySchema = new Schema<CategoryDoc>(
  {
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: LIMITS.slugMax,
      match: [SLUG_PATTERN, 'must be lowercase words separated by hyphens'],
    },
    name: { type: localizedTextSchema, required: true },
    type: { type: String, required: true, enum: PRODUCT_TYPES },
    image: { type: imageSchema },
    isActive: { type: Boolean, required: true, default: true },
    showInMenu: { type: Boolean, required: true, default: true },
    menuOrder: { type: Number, required: true, default: 0, min: 0, validate: { validator: Number.isInteger, message: 'must be a whole number' } },
    parentId: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
  },
  baseSchemaOptions
)

/** A parent must exist, be of the same type and not be the category itself. */
categorySchema.pre('validate', async function () {
  if (!this.parentId) return
  if (this.parentId.equals(this._id)) {
    this.invalidate('parentId', 'a category cannot be its own parent')
    return
  }
  const parent = await CategoryModel.findById(this.parentId).select('type parentId').lean()
  if (!parent) this.invalidate('parentId', 'parent category does not exist')
  else if (parent.type !== this.type) this.invalidate('parentId', 'parent category must be of the same type')
  else if (parent.parentId && parent.parentId.equals(this._id)) this.invalidate('parentId', 'circular parent reference')
})

categorySchema.index({ slug: 1 }, { unique: true, name: 'slug_unique' })
// No two categories of the same type may share a display name (case-insensitive) — avoids duplicate menu names.
categorySchema.index({ type: 1, 'name.en': 1 }, { unique: true, name: 'type_name_en_unique', collation: { locale: 'en', strength: 2 } })
categorySchema.index({ type: 1, 'name.ar': 1 }, { unique: true, name: 'type_name_ar_unique', collation: { locale: 'ar', strength: 2 } })
// Navigation menus: active categories of a type in menu order.
categorySchema.index({ type: 1, isActive: 1, showInMenu: 1, menuOrder: 1 }, { name: 'menu' })
categorySchema.index({ parentId: 1 }, { name: 'parent' })

categorySchema.plugin(toJSONPlugin)

export type CategoryDocument = HydratedDocument<CategoryDoc>
const CategoryModel: Model<CategoryDoc> = model<CategoryDoc>('Category', categorySchema)
export const Category = CategoryModel
