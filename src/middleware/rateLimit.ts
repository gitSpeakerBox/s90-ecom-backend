import type { Request, RequestHandler } from 'express'
import { ipKeyGenerator, rateLimit } from 'express-rate-limit'
import { AppError } from '../utils/AppError.js'

/**
 * Rate limits for the authentication endpoints (in-memory: per API process).
 * When the API runs as several instances, switch to a shared store (Redis /
 * MongoDB) so the limits apply across all of them. Accounts additionally lock
 * after repeated wrong passwords (see AUTH_LIMITS), which works across instances.
 */

const MINUTE = 60_000

function emailOf(req: Request): string {
  const body: unknown = req.body
  const email = body && typeof body === 'object' ? (body as { email?: unknown }).email : undefined
  return typeof email === 'string' ? email.trim().toLowerCase().slice(0, 254) : ''
}

const ipKey = (req: Request) => ipKeyGenerator(req.ip ?? 'unknown')

function limiter(options: {
  windowMs: number
  limit: number
  key: (req: Request) => string
  /** Count only failed attempts (status ≥ 400), so normal use is never throttled. */
  failuresOnly: boolean
  message: string
}): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    keyGenerator: options.key,
    skipSuccessfulRequests: options.failuresOnly,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, 'TOO_MANY_REQUESTS', options.message)),
  })
}

const TOO_MANY_LOGINS = 'Too many sign-in attempts. Please wait a few minutes and try again.'

export interface AuthRateLimiters {
  login: RequestHandler[]
  adminLogin: RequestHandler[]
  register: RequestHandler
  refresh: RequestHandler
  /** Google / phone sign-in (token exchange and its name / password follow-up steps). */
  firebase: RequestHandler[]
}

/** New limiter instances (each app gets its own counters). */
export function createAuthRateLimiters(): AuthRateLimiters {
  return {
    // Per IP across all emails, then per IP + email (one account cannot be guessed at quickly).
    login: [
      limiter({ windowMs: 15 * MINUTE, limit: 30, key: ipKey, failuresOnly: true, message: TOO_MANY_LOGINS }),
      limiter({ windowMs: 15 * MINUTE, limit: 5, key: (req) => `${ipKey(req)}|${emailOf(req)}`, failuresOnly: true, message: TOO_MANY_LOGINS }),
    ],
    adminLogin: [
      limiter({ windowMs: 15 * MINUTE, limit: 15, key: ipKey, failuresOnly: true, message: TOO_MANY_LOGINS }),
      limiter({ windowMs: 15 * MINUTE, limit: 5, key: (req) => `${ipKey(req)}|${emailOf(req)}`, failuresOnly: true, message: TOO_MANY_LOGINS }),
    ],
    register: limiter({
      windowMs: 60 * MINUTE,
      limit: 10,
      key: ipKey,
      failuresOnly: false,
      message: 'Too many accounts created from this network. Please try again later.',
    }),
    refresh: limiter({ windowMs: MINUTE, limit: 30, key: ipKey, failuresOnly: false, message: 'Too many requests. Please slow down.' }),
    // Failed exchanges only (invalid token, wrong password when linking): a success needs a fresh Firebase
    // sign-in, which Firebase itself rate-limits, so customers sharing a network are never throttled.
    // Wrong link passwords also count towards the account lockout.
    firebase: [limiter({ windowMs: 15 * MINUTE, limit: 30, key: ipKey, failuresOnly: true, message: TOO_MANY_LOGINS })],
  }
}
