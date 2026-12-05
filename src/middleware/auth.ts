import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { authErrors, hasAdminAccess, permissionsFor } from '../auth/auth.service.js'
import type { SessionCookies } from '../auth/cookies.js'
import { findSession, revokeUserSessions, touchSession } from '../auth/session.service.js'
import { csrfTokenFor, safeEqual } from '../auth/tokens.js'
import type { SessionDocument } from '../models/session.model.js'
import { User, type UserDocument } from '../models/user.model.js'
import type { AdminPermission, SessionScope } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'

/** The signed-in user of this request, set by `requireSession`. */
export interface AuthContext {
  user: UserDocument
  session: SessionDocument
  /** Raw session token from the cookie (used to derive the CSRF token). */
  token: string
  scope: SessionScope
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
export const CSRF_HEADER = 'x-csrf-token'

/** The auth context of a route behind `requireSession` (a programming error otherwise). */
export function authOf(req: Request): AuthContext {
  if (!req.auth) throw new Error('requireSession must run before this handler')
  return req.auth
}

export interface AuthMiddleware {
  /** Loads the session from its cookie; re-checks the account (exists, active, admin role) on every request. */
  requireSession(scope: SessionScope): RequestHandler
  /**
   * Routes open to guests and signed-in customers (checkout): loads the session
   * like `requireSession` when there is a valid one (and then checks the CSRF
   * header); without one the request continues as a guest. Blocked accounts are still refused.
   */
  optionalSession(scope: SessionScope): RequestHandler
  /** For POST/PUT/PATCH/DELETE behind `requireSession`: the X-CSRF-Token header must match the session. */
  requireCsrf: RequestHandler
  /** Admin routes: every listed permission must be granted by the user's stored roles. */
  requirePermission(...permissions: AdminPermission[]): RequestHandler
  /** Checks the CSRF header against a session token (for handlers that resolve the session themselves). */
  csrfMatches(req: Request, token: string): boolean
}

export function createAuthMiddleware(cookies: SessionCookies): AuthMiddleware {
  const csrfMatches = (req: Request, token: string) => {
    const header = req.get(CSRF_HEADER)
    return typeof header === 'string' && safeEqual(header, csrfTokenFor(token))
  }

  const requireSession = (scope: SessionScope): RequestHandler =>
    async function requireSessionHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
      const token = cookies.read(req, scope)
      if (!token) throw authErrors.unauthenticated()

      const session = await findSession(token, scope)
      if (!session) {
        cookies.clear(res, scope)
        throw authErrors.unauthenticated()
      }

      const user = await User.findById(session.userId)
      if (!user) {
        await session.deleteOne()
        cookies.clear(res, scope)
        throw authErrors.unauthenticated()
      }
      if (user.status !== 'active') {
        if (scope === 'admin') {
          // Blocked staff/admin: end every session of the account.
          await revokeUserSessions(user._id)
          cookies.clear(res, scope)
        }
        // Blocked customer: the session gives no access (this check runs on every
        // request) but is kept, so every page load answers ACCOUNT_BLOCKED and the
        // storefront keeps showing the blocked-account page. Unblocking deletes it.
        throw authErrors.blocked()
      }
      if (scope === 'admin' && !hasAdminAccess(user.roles)) {
        await revokeUserSessions(user._id, 'admin')
        cookies.clear(res, scope)
        throw authErrors.noAdminAccess()
      }

      await touchSession(session)
      req.auth = { user, session, token, scope }
      next()
    }

  const requireCsrf: RequestHandler = (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next()
    if (!csrfMatches(req, authOf(req).token)) {
      throw new AppError(403, 'CSRF_TOKEN_INVALID', 'Missing or invalid CSRF token. Reload the page and try again.')
    }
    next()
  }

  const requirePermission =
    (...permissions: AdminPermission[]): RequestHandler =>
    (req, _res, next) => {
      const auth = authOf(req)
      if (auth.scope !== 'admin') throw authErrors.noAdminAccess()
      const granted = new Set(permissionsFor(auth.user.roles))
      if (!permissions.every((p) => granted.has(p))) throw authErrors.forbidden()
      next()
    }

  const optionalSession = (scope: SessionScope): RequestHandler => {
    const load = requireSession(scope)
    return async function optionalSessionHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        await new Promise<void>((resolve, reject) => {
          Promise.resolve(load(req, res, (err?: unknown) => (err ? reject(err) : resolve()))).catch(reject)
        })
      } catch (err) {
        if (err instanceof AppError && err.code === 'UNAUTHENTICATED') {
          req.auth = undefined
          return next()
        }
        throw err
      }
      requireCsrf(req, res, next)
    }
  }

  return { requireSession, optionalSession, requireCsrf, requirePermission, csrfMatches }
}
