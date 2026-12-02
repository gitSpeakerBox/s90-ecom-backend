import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { SessionDoc } from '../types/documents.js'
import { SESSION_SCOPES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions } from './shared.js'

/**
 * Session — one per signed-in browser (storefront or Admin). Server-side
 * sessions can be revoked instantly (logout, blocked account, role removed).
 * Expired sessions are deleted automatically by MongoDB (TTL index).
 */
export const sessionSchema = new Schema<SessionDoc>(
  {
    tokenHash: { type: String, required: true, match: [/^[a-f0-9]{64}$/, 'must be a SHA-256 hex digest'] },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    scope: { type: String, required: true, enum: SESSION_SCOPES },
    expiresAt: { type: Date, required: true },
    absoluteExpiresAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true, default: () => new Date() },
    ip: { type: String, maxlength: 64 },
    userAgent: { type: String, maxlength: 300 },
  },
  baseSchemaOptions
)

sessionSchema.index({ tokenHash: 1 }, { unique: true, name: 'token_unique' })
sessionSchema.index({ userId: 1, scope: 1 }, { name: 'user_sessions' })
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'expires_ttl' })

sessionSchema.plugin(toJSONPlugin, { hide: ['tokenHash'] })

export type SessionDocument = HydratedDocument<SessionDoc>
export const Session: Model<SessionDoc> = model<SessionDoc>('Session', sessionSchema)
