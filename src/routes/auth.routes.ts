import { Router, type Request, type RequestHandler, type Response } from 'express'
import { permissionsFor, registerCustomer, toCurrentUser, verifyCredentials } from '../auth/auth.service.js'
import type { SessionCookies } from '../auth/cookies.js'
import { createSession, findSession, revokeSession, rotateSession, type IssuedSession } from '../auth/session.service.js'
import { csrfTokenFor } from '../auth/tokens.js'
import type { AuthMiddleware } from '../middleware/auth.js'
import { authOf } from '../middleware/auth.js'
import type { AuthRateLimiters } from '../middleware/rateLimit.js'
import type { UserDocument } from '../models/user.model.js'
import type { AdminSessionResponse, AuthSessionResponse, DataResponse } from '../types/dto/responses.js'
import type { SessionScope } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { loginSchema, registerSchema } from '../validation/account.schemas.js'

/**
 * Sign-in endpoints for the storefront (/api/auth) and the Admin
 * (/api/admin/auth). Both share the same session mechanics; the scope decides
 * the cookie, the lifetimes and who may sign in.
 */

export interface AuthDeps {
  cookies: SessionCookies
  auth: AuthMiddleware
  limiters: AuthRateLimiters
}

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  next()
}

function sessionPayload(user: UserDocument, issued: IssuedSession): AuthSessionResponse {
  return {
    user: toCurrentUser(user),
    csrfToken: csrfTokenFor(issued.token),
    expiresAt: issued.session.expiresAt.toISOString(),
    absoluteExpiresAt: issued.session.absoluteExpiresAt.toISOString(),
  }
}

function adminPayload(user: UserDocument, issued: IssuedSession): AdminSessionResponse {
  return { ...sessionPayload(user, issued), permissions: permissionsFor(user.roles) }
}

function payloadFor(scope: SessionScope, user: UserDocument, issued: IssuedSession): AuthSessionResponse | AdminSessionResponse {
  return scope === 'admin' ? adminPayload(user, issued) : sessionPayload(user, issued)
}

/** login / logout / me / refresh for one scope. */
function sessionRoutes(router: Router, scope: SessionScope, { cookies, auth, limiters }: AuthDeps): void {
  const issue = async (req: Request, res: Response, user: UserDocument): Promise<IssuedSession> => {
    // A new token on every sign-in (no session fixation); the browser's previous session is ended.
    const previous = cookies.read(req, scope)
    if (previous) await revokeSession(previous, scope)
    const issued = await createSession(user._id, scope, req)
    cookies.set(res, scope, issued.token, issued.session.absoluteExpiresAt)
    return issued
  }

  router.post('/login', ...(scope === 'admin' ? limiters.adminLogin : limiters.login), async (req, res) => {
    const input = loginSchema.parse(req.body)
    const user = await verifyCredentials(input.email, input.password, scope)
    const issued = await issue(req, res, user)
    res.json({ data: payloadFor(scope, user, issued) } satisfies DataResponse<unknown>)
  })

  router.post('/logout', async (req, res) => {
    const token = cookies.read(req, scope)
    const session = token ? await findSession(token, scope) : null
    if (token && session) {
      // Only the page that owns the session may end it.
      if (!auth.csrfMatches(req, token)) {
        throw new AppError(403, 'CSRF_TOKEN_INVALID', 'Missing or invalid CSRF token. Reload the page and try again.')
      }
      await revokeSession(token, scope)
    }
    cookies.clear(res, scope)
    res.status(204).end()
  })

  router.get('/me', auth.requireSession(scope), (req, res) => {
    const { user, session, token } = authOf(req)
    res.json({ data: payloadFor(scope, user, { session, token }) })
  })

  router.post('/refresh', limiters.refresh, auth.requireSession(scope), auth.requireCsrf, async (req, res) => {
    const { user, session } = authOf(req)
    const issued = await rotateSession(session, req)
    if (!issued) throw new AppError(409, 'SESSION_CHANGED', 'The session was refreshed elsewhere. Reload the page.')
    cookies.set(res, scope, issued.token, issued.session.absoluteExpiresAt)
    res.json({ data: payloadFor(scope, user, issued) })
  })
}

/** /api/auth — storefront customers. */
export function createAuthRouter(deps: AuthDeps): Router {
  const router = Router()
  router.use(noStore)

  router.post('/register', deps.limiters.register, async (req, res) => {
    // Unknown fields (roles, status…) are stripped: public sign-up only ever creates customers.
    const input = registerSchema.parse(req.body)
    const user = await registerCustomer(input)
    const previous = deps.cookies.read(req, 'customer')
    if (previous) await revokeSession(previous, 'customer')
    const issued = await createSession(user._id, 'customer', req)
    deps.cookies.set(res, 'customer', issued.token, issued.session.absoluteExpiresAt)
    res.status(201).json({ data: sessionPayload(user, issued) } satisfies DataResponse<AuthSessionResponse>)
  })

  sessionRoutes(router, 'customer', deps)
  return router
}

/** /api/admin/auth — staff and admins. */
export function createAdminAuthRouter(deps: AuthDeps): Router {
  const router = Router()
  router.use(noStore)
  sessionRoutes(router, 'admin', deps)
  return router
}
