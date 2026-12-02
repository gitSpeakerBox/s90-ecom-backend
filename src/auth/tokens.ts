import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** Random session token for the cookie (256 bits, URL-safe, 43 characters). */
export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url')
}

/** What the database stores instead of the token itself. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * CSRF token for a session, derived from the session token (which lives in an
 * HttpOnly cookie that scripts cannot read). Another site can read neither the
 * cookie nor the API responses carrying this value, so it cannot forge the
 * X-CSRF-Token header.
 */
export function csrfTokenFor(sessionToken: string): string {
  return createHash('sha256').update(`s90-csrf:${sessionToken}`).digest('base64url')
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
