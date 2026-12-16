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
  /** Requests this limiter ignores (e.g. product lists without a search term). */
  skip?: (req: Request) => boolean
}): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    keyGenerator: options.key,
    skipSuccessfulRequests: options.failuresOnly,
    ...(options.skip ? { skip: options.skip } : {}),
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
  /** Google / Apple / phone sign-in (token exchange and its name / password follow-up steps). */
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

const SLOW_DOWN = 'Too many requests. Please slow down and try again in a moment.'

export interface StorefrontRateLimiters {
  /** POST /checkout/orders — placing orders. */
  checkoutOrder: RequestHandler
  /** POST /checkout/quote — pricing the cart (called as the cart changes). */
  quote: RequestHandler
  /** POST /checkout/coupons — the coupon list of the Order Summary. */
  couponList: RequestHandler
  /** POST /checkout/coupons/apply — typed coupon codes (failed attempts only: guessing codes). */
  couponApply: RequestHandler
  /** GET /payments/links/:token — payment-link lookups (failed attempts only: guessing tokens). */
  paymentLink: RequestHandler
  /** GET /products?q= — product search (only requests with a search term). */
  productSearch: RequestHandler
  /** POST /account/password — wrong current passwords (they also count towards the account lockout). */
  passwordChange: RequestHandler
}

/**
 * Per-IP limits for the storefront's costly or guessable endpoints (answers
 * 429 TOO_MANY_REQUESTS). Generous enough for customers sharing a network;
 * in-memory per process like the auth limits above.
 */
export function createStorefrontRateLimiters(): StorefrontRateLimiters {
  return {
    checkoutOrder: limiter({ windowMs: 10 * MINUTE, limit: 20, key: ipKey, failuresOnly: false, message: 'Too many orders from this network. Please wait a few minutes and try again.' }),
    quote: limiter({ windowMs: MINUTE, limit: 120, key: ipKey, failuresOnly: false, message: SLOW_DOWN }),
    couponList: limiter({ windowMs: MINUTE, limit: 60, key: ipKey, failuresOnly: false, message: SLOW_DOWN }),
    couponApply: limiter({ windowMs: 15 * MINUTE, limit: 20, key: ipKey, failuresOnly: true, message: 'Too many coupon attempts. Please wait a few minutes and try again.' }),
    paymentLink: limiter({ windowMs: 15 * MINUTE, limit: 20, key: ipKey, failuresOnly: true, message: SLOW_DOWN }),
    productSearch: limiter({
      windowMs: MINUTE,
      limit: 60,
      key: ipKey,
      failuresOnly: false,
      message: SLOW_DOWN,
      skip: (req) => typeof req.query.q !== 'string' || req.query.q.trim() === '',
    }),
    passwordChange: limiter({ windowMs: 15 * MINUTE, limit: 5, key: ipKey, failuresOnly: true, message: 'Too many password attempts. Please wait a few minutes and try again.' }),
  }
}
