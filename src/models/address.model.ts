import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { AddressDoc } from '../types/documents.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, phoneSchema, toE164 } from './shared.js'

/** Address — a customer's saved delivery addresses (at most one default per user). */
export const addressSchema = new Schema<AddressDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    label: { type: String, trim: true, maxlength: 40 },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: phoneSchema, required: true },
    countryCode: { type: String, required: true, trim: true, uppercase: true, match: [/^[A-Z]{2}$/, 'must be a 2-letter ISO country code'] },
    region: { type: String, trim: true, maxlength: 80 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    street: { type: String, required: true, trim: true, maxlength: 250 },
    postalCode: { type: String, trim: true, maxlength: 12, match: [/^[A-Za-z0-9 -]{2,12}$/, 'use 2–12 letters, numbers, spaces or dashes'] },
    isDefault: { type: Boolean, required: true, default: false },
  },
  baseSchemaOptions
)

addressSchema.pre('validate', function () {
  if (this.phone) this.phone.e164 = toE164(this.phone)
})

addressSchema.index({ userId: 1, createdAt: -1 }, { name: 'user_addresses' })
// Only one default address per user.
addressSchema.index({ userId: 1 }, { unique: true, name: 'one_default_per_user', partialFilterExpression: { isDefault: true } })

addressSchema.plugin(toJSONPlugin)

export type AddressDocument = HydratedDocument<AddressDoc>
export const Address: Model<AddressDoc> = model<AddressDoc>('Address', addressSchema)
