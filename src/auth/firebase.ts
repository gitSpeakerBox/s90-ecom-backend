import { initializeApp, type App } from 'firebase-admin/app'
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth'
import type { AppConfig } from '../config/env.js'
import { AppError } from '../utils/AppError.js'
import { logger } from '../utils/logger.js'

/**
 * Firebase is used only to prove who the customer is (Google account, Apple
 * ID or phone number). The browser signs in with Firebase, sends the resulting ID
 * token once, and the backend then starts its own cookie session; Firebase
 * sessions are never trusted beyond that single exchange.
 *
 * Verification needs only the (public) project ID: the Admin SDK checks the
 * token's signature against Google's public keys, its audience/issuer (this
 * project), expiry and issue time. No service-account secret is required.
 */

/** A sign-in older than this cannot be exchanged for a session (limits the replay of a leaked token). */
const MAX_SIGN_IN_AGE_MS = 10 * 60_000

export type FirebaseIdentity =
  | {
      provider: 'google'
      /** Google account ID (`sub` of the Google identity): stable, unlike the e-mail address. */
      googleId: string
      email?: string
      emailVerified: boolean
      name?: string
    }
  | {
      provider: 'apple'
      /** Apple user ID (`sub` of the Apple identity, e.g. 001234.abcdef….1234): stable for this app. */
      appleId: string
      /** The Apple ID's email, or its private relay address (…@privaterelay.appleid.com). May be absent. */
      email?: string
      emailVerified: boolean
      /** True for an Apple "Hide My Email" relay address. */
      privateRelay: boolean
      /** Only present when Firebase stored a name (Apple sends it on the first authorization only). */
      name?: string
    }
  | {
      provider: 'phone'
      /** Verified by the SMS code, in E.164 format (e.g. +97455123456). */
      phoneE164: string
    }

export interface FirebaseVerifier {
  /** Resolves the verified identity, or throws 401 FIREBASE_TOKEN_INVALID / 503 FIREBASE_NOT_CONFIGURED. */
  verify(idToken: string): Promise<FirebaseIdentity>
}

const invalidToken = () => new AppError(401, 'FIREBASE_TOKEN_INVALID', 'The sign-in could not be verified. Please try again.')
const verifierUnavailable = () => new AppError(503, 'AUTH_PROVIDER_UNAVAILABLE', 'Sign-in with Google, Apple or phone is temporarily unavailable. Please try again in a moment.')

/** Longest wait for Firebase (it may fetch Google's public keys) before answering 503. */
const VERIFY_TIMEOUT_MS = 10_000
const TIMED_OUT = Symbol('timed out')

export const unconfiguredFirebase: FirebaseVerifier = {
  verify() {
    return Promise.reject(new AppError(503, 'FIREBASE_NOT_CONFIGURED', 'Google, Apple and phone sign-in are not available right now. Please sign in with your email address.'))
  },
}

/** Turns verified token claims into an identity; anything unexpected is refused. */
export function identityFromToken(decoded: DecodedIdToken, now = Date.now()): FirebaseIdentity {
  const authTimeMs = decoded.auth_time * 1000
  if (!Number.isFinite(authTimeMs) || now - authTimeMs > MAX_SIGN_IN_AGE_MS || authTimeMs - now > 60_000) throw invalidToken()

  const method = decoded.firebase?.sign_in_provider
  if (method === 'google.com') {
    const googleId = decoded.firebase.identities?.['google.com']?.[0]
    if (typeof googleId !== 'string' || !/^[\w-]{1,255}$/.test(googleId)) throw invalidToken()
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : undefined
    const name = typeof decoded.name === 'string' ? decoded.name.trim() : undefined
    return { provider: 'google', googleId, ...(email ? { email } : {}), emailVerified: decoded.email_verified === true, ...(name ? { name } : {}) }
  }
  if (method === 'apple.com') {
    // The provider comes from the signed token (Firebase), never from the request body.
    const appleId = decoded.firebase.identities?.['apple.com']?.[0]
    if (typeof appleId !== 'string' || !/^[\w.-]{1,255}$/.test(appleId)) throw invalidToken()
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : undefined
    const name = typeof decoded.name === 'string' ? decoded.name.trim() : undefined
    return {
      provider: 'apple',
      appleId,
      ...(email ? { email } : {}),
      emailVerified: decoded.email_verified === true,
      privateRelay: Boolean(email?.endsWith('@privaterelay.appleid.com')),
      ...(name ? { name } : {}),
    }
  }
  if (method === 'phone') {
    const phone = decoded.phone_number
    if (typeof phone !== 'string' || !/^\+\d{6,18}$/.test(phone)) throw invalidToken()
    return { provider: 'phone', phoneE164: phone }
  }
  // Anonymous, e-mail link, other providers…: not accepted.
  throw invalidToken()
}

export function createFirebaseVerifier(config: NonNullable<AppConfig['firebase']>): FirebaseVerifier {
  let app: App | undefined
  const auth = () => {
    // A named app, so it never clashes with another Firebase initialisation in the process.
    app ??= initializeApp({ projectId: config.projectId }, 's90-customer-auth')
    return getAuth(app)
  }
  if (config.emulatorHost) logger.warn('Firebase Auth emulator in use: ID tokens are not signature-checked (development only)', { host: config.emulatorHost })

  return {
    async verify(idToken) {
      let decoded: DecodedIdToken
      let timer: NodeJS.Timeout | undefined
      try {
        const result = await Promise.race([
          auth().verifyIdToken(idToken),
          new Promise<typeof TIMED_OUT>((resolve) => {
            timer = setTimeout(() => resolve(TIMED_OUT), VERIFY_TIMEOUT_MS)
            timer.unref()
          }),
        ])
        if (result === TIMED_OUT) {
          logger.warn('Firebase ID token verification timed out', { timeoutMs: VERIFY_TIMEOUT_MS })
          throw verifierUnavailable()
        }
        decoded = result
      } catch (err) {
        if (err instanceof AppError) throw err
        // The token itself is never logged.
        logger.warn('Firebase ID token rejected', { reason: (err as { code?: string }).code ?? (err instanceof Error ? err.name : 'unknown') })
        throw invalidToken()
      } finally {
        clearTimeout(timer)
      }
      return identityFromToken(decoded)
    },
  }
}
