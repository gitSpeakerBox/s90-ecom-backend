import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { SettingDoc } from '../types/documents.js'
import { SETTING_KEYS } from '../types/enums.js'
import { SETTING_VALUE_SCHEMAS } from '../validation/setting.schemas.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions } from './shared.js'

/**
 * Setting — store configuration, one document per key (shipping rules,
 * currency rates, default jersey option prices, countries). Each value is
 * validated against its key's Zod schema (validation/setting.schemas.ts).
 */
export const settingSchema = new Schema<SettingDoc>(
  {
    key: { type: String, required: true, enum: SETTING_KEYS, immutable: true },
    value: { type: Schema.Types.Mixed, required: true },
    description: { type: String, trim: true, maxlength: 200 },
  },
  baseSchemaOptions
)

settingSchema.pre('validate', function () {
  const schema = SETTING_VALUE_SCHEMAS[this.key]
  if (!schema) return
  const result = schema.safeParse(this.value)
  if (!result.success) {
    for (const issue of result.error.issues) {
      this.invalidate(['value', ...issue.path.map(String)].join('.'), issue.message)
    }
  } else {
    this.value = result.data
  }
})

settingSchema.index({ key: 1 }, { unique: true, name: 'key_unique' })

settingSchema.plugin(toJSONPlugin)

export type SettingDocument = HydratedDocument<SettingDoc>
export const Setting: Model<SettingDoc> = model<SettingDoc>('Setting', settingSchema)
