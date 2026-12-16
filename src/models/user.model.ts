import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { LinkedProviderDoc, UserDoc } from '../types/documents.js'
import { AUTH_PROVIDERS, USER_ROLES, USER_STATUSES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, phoneSchema, toE164 } from './shared.js'

/**
 * User — customers, staff and admins (`roles`).
 * Passwords are never stored: only an Argon2id or bcrypt hash, excluded from
 * queries by default (`select: false`) and never serialised to JSON.
 */

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** Argon2id (PHC string) or bcrypt ($2a/$2b/$2y$) — anything else is rejected, so a plaintext password cannot be saved. */
export const PASSWORD_HASH_PATTERN = /^(\$argon2id\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+|\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53})$/

const providerSchema = new Schema<LinkedProviderDoc>(
  {
    provider: { type: String, required: true, enum: AUTH_PROVIDERS },
    providerUserId: { type: String, trim: true, maxlength: 255 },
    linkedAt: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false }
)

export const userSchema = new Schema<UserDoc>(
  {
    firstName: { type: String, required: true, trim: true, maxlength: 80 },
    lastName: { type: String, trim: true, maxlength: 80 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254, match: [EMAIL_PATTERN, 'is not a valid email address'] },
    phone: { type: phoneSchema },
    passwordHash: {
      type: String,
      select: false,
      match: [PASSWORD_HASH_PATTERN, 'must be an Argon2id or bcrypt hash (plaintext passwords are not allowed)'],
    },
    roles: {
      type: [{ type: String, enum: USER_ROLES }],
      default: () => ['customer'],
      validate: { validator: (v: string[]) => v.length > 0 && new Set(v).size === v.length, message: 'needs at least one role, without duplicates' },
    },
    providers: { type: [providerSchema], default: [] },
    status: { type: String, required: true, enum: USER_STATUSES, default: 'active' },
    emailVerifiedAt: { type: Date },
    phoneVerifiedAt: { type: Date },
    lastLoginAt: { type: Date },
    failedLoginAttempts: { type: Number, required: true, default: 0, min: 0 },
    lockedUntil: { type: Date },
  },
  baseSchemaOptions
)

userSchema.pre('validate', function () {
  if (this.phone) this.phone.e164 = toE164(this.phone)
  if (!this.email && !this.phone) this.invalidate('email', 'an account needs an email address or a phone number')
  if (this.providers.some((p) => p.provider === 'google' && !p.providerUserId)) {
    this.invalidate('providers', 'a Google provider needs its providerUserId')
  }
  if (this.providers.some((p) => p.provider === 'apple' && !p.providerUserId)) {
    this.invalidate('providers', 'an Apple provider needs its providerUserId')
  }
  if (new Set(this.providers.map((p) => p.provider)).size !== this.providers.length) {
    this.invalidate('providers', 'each sign-in provider can be linked once')
  }
})

// Unique when present (guests/phone-only users have no email, email-only users no phone).
userSchema.index({ email: 1 }, { unique: true, name: 'email_unique', partialFilterExpression: { email: { $type: 'string' } } })
userSchema.index({ 'phone.e164': 1 }, { unique: true, name: 'phone_unique', partialFilterExpression: { 'phone.e164': { $type: 'string' } } })
userSchema.index(
  { 'providers.provider': 1, 'providers.providerUserId': 1 },
  { unique: true, name: 'provider_account_unique', partialFilterExpression: { 'providers.providerUserId': { $type: 'string' } } }
)
userSchema.index({ roles: 1, status: 1 }, { name: 'roles_status' })
userSchema.index({ createdAt: -1 }, { name: 'newest' })

userSchema.plugin(toJSONPlugin, { hide: ['passwordHash', 'failedLoginAttempts', 'lockedUntil'] })

export type UserDocument = HydratedDocument<UserDoc>
export const User: Model<UserDoc> = model<UserDoc>('User', userSchema)
