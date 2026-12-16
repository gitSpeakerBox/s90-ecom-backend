import type { Request } from 'express'
import type { Types } from 'mongoose'
import { Session, type SessionDocument } from '../models/session.model.js'
import { AUTH_LIMITS, SESSION_LIFETIMES, type SessionScope } from '../types/enums.js'
import { generateSessionToken, hashToken } from './tokens.js'

/** Server-side sessions: create, look up, keep alive, rotate and revoke. */

export interface IssuedSession {
  session: SessionDocument
  /** The raw token for the cookie. Never stored or logged. */
  token: string
}

function clientInfo(req: Request): { ip?: string; userAgent?: string } {
  const userAgent = req.get('user-agent')?.slice(0, 300)
  return { ...(req.ip ? { ip: req.ip.slice(0, 64) } : {}), ...(userAgent ? { userAgent } : {}) }
}

function idleExpiry(scope: SessionScope, now: Date, absolute: Date): Date {
  return new Date(Math.min(now.getTime() + SESSION_LIFETIMES[scope].idleMs, absolute.getTime()))
}

export async function createSession(userId: Types.ObjectId, scope: SessionScope, req: Request): Promise<IssuedSession> {
  const now = new Date()
  const absoluteExpiresAt = new Date(now.getTime() + SESSION_LIFETIMES[scope].absoluteMs)
  const token = generateSessionToken()
  const session = await Session.create({
    tokenHash: hashToken(token),
    userId,
    scope,
    expiresAt: idleExpiry(scope, now, absoluteExpiresAt),
    absoluteExpiresAt,
    lastSeenAt: now,
    ...clientInfo(req),
  })
  return { session, token }
}

/** The live session for a cookie token, or null (unknown, other scope or expired). */
export async function findSession(token: string, scope: SessionScope): Promise<SessionDocument | null> {
  const session = await Session.findOne({ tokenHash: hashToken(token), scope })
  if (!session) return null
  const now = Date.now()
  if (session.expiresAt.getTime() <= now || session.absoluteExpiresAt.getTime() <= now) {
    // MongoDB's TTL monitor runs about once a minute; never honour an expired session in between.
    await Session.deleteOne({ _id: session._id })
    return null
  }
  return session
}

/** Pushes the idle expiry forward (at most every few minutes, to limit writes). */
export async function touchSession(session: SessionDocument): Promise<void> {
  const now = new Date()
  if (now.getTime() - session.lastSeenAt.getTime() < AUTH_LIMITS.sessionTouchIntervalMs) return
  const expiresAt = idleExpiry(session.scope, now, session.absoluteExpiresAt)
  await Session.updateOne({ _id: session._id }, { $set: { lastSeenAt: now, expiresAt } })
  session.lastSeenAt = now
  session.expiresAt = expiresAt
}

/** Replaces the session token (refresh). The old cookie stops working immediately. */
export async function rotateSession(session: SessionDocument, req: Request): Promise<IssuedSession | null> {
  const now = new Date()
  const token = generateSessionToken()
  const expiresAt = idleExpiry(session.scope, now, session.absoluteExpiresAt)
  // Conditional on the old hash: of two concurrent refreshes only one wins.
  const updated = await Session.findOneAndUpdate(
    { _id: session._id, tokenHash: session.tokenHash },
    { $set: { tokenHash: hashToken(token), lastSeenAt: now, expiresAt, ...clientInfo(req) } },
    { returnDocument: 'after' }
  )
  return updated ? { session: updated, token } : null
}

export async function revokeSession(token: string, scope: SessionScope): Promise<void> {
  await Session.deleteOne({ tokenHash: hashToken(token), scope })
}

/** Signs a user out of every other session (e.g. after a password change), keeping the current one. */
export async function revokeOtherSessions(userId: Types.ObjectId, keepSessionId: Types.ObjectId): Promise<number> {
  const result = await Session.deleteMany({ userId, _id: { $ne: keepSessionId } })
  return result.deletedCount
}

/** Signs a user out everywhere (e.g. when blocked or when roles change). */
export async function revokeUserSessions(userId: Types.ObjectId, scope?: SessionScope): Promise<number> {
  const result = await Session.deleteMany({ userId, ...(scope ? { scope } : {}) })
  return result.deletedCount
}
