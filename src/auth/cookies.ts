import type { CookieOptions, Request, Response } from 'express'
import type { AppConfig } from '../config/env.js'
import type { SessionScope } from '../types/enums.js'

/**
 * Session cookies: HttpOnly (invisible to JavaScript), SameSite (Strict by
 * default), Secure in production (HTTPS only, `__Secure-` name prefix).
 * The storefront and Admin use separate cookies; the Admin cookie is only
 * sent to /api/admin.
 */
const BASE_NAMES: Record<SessionScope, string> = { customer: 's90_sid', admin: 's90_admin_sid' }
const PATHS: Record<SessionScope, string> = { customer: '/api', admin: '/api/admin' }
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/

export interface SessionCookies {
  name(scope: SessionScope): string
  read(req: Request, scope: SessionScope): string | undefined
  set(res: Response, scope: SessionScope, token: string, expires: Date): void
  clear(res: Response, scope: SessionScope): void
}

export function createSessionCookies(config: AppConfig['cookies']): SessionCookies {
  const name = (scope: SessionScope) => (config.secure ? `__Secure-${BASE_NAMES[scope]}` : BASE_NAMES[scope])
  const options = (scope: SessionScope): CookieOptions => ({
    httpOnly: true,
    secure: config.secure,
    sameSite: config.sameSite,
    path: PATHS[scope],
  })
  return {
    name,
    read(req, scope) {
      const cookies: unknown = req.cookies
      if (!cookies || typeof cookies !== 'object') return undefined
      const value = (cookies as Record<string, unknown>)[name(scope)]
      // Malformed values are ignored without a database lookup.
      return typeof value === 'string' && TOKEN_FORMAT.test(value) ? value : undefined
    },
    set(res, scope, token, expires) {
      res.cookie(name(scope), token, { ...options(scope), expires })
    },
    clear(res, scope) {
      res.clearCookie(name(scope), options(scope))
    },
  }
}
