import type { Schema } from 'mongoose'

/**
 * JSON output for API responses: `id` (string) instead of `_id`, and fields
 * listed in `hide` (e.g. passwordHash) never serialised.
 */
export function toJSONPlugin(schema: Schema, options: { hide?: string[] } = {}): void {
  const hide = options.hide ?? []
  const transform = (_doc: unknown, ret: Record<string, unknown>) => {
    if (ret._id !== undefined) {
      ret.id = String(ret._id)
      delete ret._id
    }
    for (const field of hide) delete ret[field]
    return ret
  }
  // Only JSON output is changed; toObject() keeps `_id` for internal use.
  schema.set('toJSON', { virtuals: false, transform })
}
