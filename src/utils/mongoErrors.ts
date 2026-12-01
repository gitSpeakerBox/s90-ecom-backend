/**
 * MongoDB error helpers. A unique-index violation is error code 11000; the
 * driver reports the conflicting fields in `keyValue` (or only in the message
 * for some index types).
 */

interface DuplicateKeyError {
  code: 11000
  keyValue?: Record<string, unknown>
  message: string
}

export function isDuplicateKeyError(err: unknown): err is DuplicateKeyError {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000
}

/** Field names involved in a duplicate-key error, e.g. ["slug"]. */
export function duplicateKeyFields(err: DuplicateKeyError): string[] {
  if (err.keyValue && Object.keys(err.keyValue).length > 0) return Object.keys(err.keyValue)
  const match = /index: (\S+)/.exec(err.message)
  return match?.[1] ? [match[1].replace(/_-?1(_|$)/g, '$1').replace(/_$/, '')] : []
}
