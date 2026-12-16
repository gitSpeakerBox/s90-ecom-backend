import type { Types } from 'mongoose'
import { User, type UserDocument } from '../models/user.model.js'
import type { CurrentUserResponse } from '../types/dto/responses.js'
import type { RegisterRequest } from '../types/dto/requests.js'
import { ADMIN_ROLES, AUTH_LIMITS, ROLE_PERMISSIONS, type AdminPermission, type AdminRole, type SessionScope, type UserRole } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { duplicateKeyFields, isDuplicateKeyError } from '../utils/mongoErrors.js'
import { hashPassword, verifyAgainstDummy, verifyPassword } from './password.js'
import { claimOrdersByEmail } from '../services/account.service.js'
import { logger } from '../utils/logger.js'
import type { FirebaseIdentity } from './firebase.js'

/** Account rules: registration, credential checks, roles and permissions. */

export const authErrors = {
  unauthenticated: () => new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.'),
  blocked: () => new AppError(403, 'ACCOUNT_BLOCKED', 'Your account has been blocked. Your account access has been restricted. Please contact the store administrator for assistance.'),
  locked: (until: Date) =>
    new AppError(
      429,
      'ACCOUNT_LOCKED',
      `Too many failed sign-in attempts. Try again in ${Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000))} minute(s).`
    ),
  noAdminAccess: () => new AppError(403, 'ADMIN_ACCESS_DENIED', 'This account does not have access to the admin dashboard.'),
  forbidden: () => new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'),
  emailTaken: () => new AppError(409, 'EMAIL_TAKEN', 'An account with this email address already exists.', { fields: ['email'] }),
  phoneTaken: () => new AppError(409, 'PHONE_TAKEN', 'An account with this phone number already exists.', { fields: ['phone'] }),
  // Google / Apple / phone sign-in (Firebase)
  signInMethodNotAllowed: () =>
    new AppError(403, 'SIGN_IN_METHOD_NOT_ALLOWED', 'This account can only sign in with its email address and password.'),
  googleEmailUnverified: () =>
    new AppError(403, 'GOOGLE_EMAIL_UNVERIFIED', 'The email address of this Google account is not verified. Verify it with Google or sign in another way.'),
  profileRequired: () =>
    new AppError(422, 'PROFILE_REQUIRED', 'Please enter your name to create your S90 Stores account.', [{ path: 'firstName', message: 'is required' }]),
  linkPasswordRequired: (method: FirebaseIdentity['provider']) =>
    new AppError(
      409,
      'LINK_PASSWORD_REQUIRED',
      `An S90 Stores account already uses this ${method === 'phone' ? 'phone number' : 'email address'}. Enter that account's password to connect it.`,
      { method }
    ),
  linkPasswordInvalid: () => new AppError(401, 'LINK_PASSWORD_INVALID', 'Incorrect password.', [{ path: 'password', message: 'is incorrect' }]),
  linkUnavailable: (method: FirebaseIdentity['provider']) =>
    new AppError(
      409,
      'ACCOUNT_LINK_UNAVAILABLE',
      `This ${method === 'phone' ? 'phone number' : 'email address'} belongs to another S90 Stores account. Sign in with that account's usual method.`,
      { method }
    ),
  appleEmailMissing: () =>
    new AppError(422, 'APPLE_EMAIL_MISSING', 'Your Apple ID did not share an email address, so an account cannot be created with it. Please sign in another way.'),
  phoneMismatch: () => new AppError(400, 'VALIDATION_ERROR', 'The phone number does not match the verified number.', [{ path: 'dialCode', message: 'does not match the verified phone number' }]),
}

export function adminRolesOf(roles: readonly UserRole[]): AdminRole[] {
  return roles.filter((r): r is AdminRole => (ADMIN_ROLES as readonly string[]).includes(r))
}

export function hasAdminAccess(roles: readonly UserRole[]): boolean {
  return adminRolesOf(roles).length > 0
}

/** Permissions come from the roles stored in the database, never from the request. */
export function permissionsFor(roles: readonly UserRole[]): AdminPermission[] {
  const granted = new Set<AdminPermission>()
  for (const role of adminRolesOf(roles)) for (const permission of ROLE_PERMISSIONS[role]) granted.add(permission)
  return [...granted]
}

export function toCurrentUser(user: UserDocument): CurrentUserResponse {
  return {
    id: user.id as string,
    firstName: user.firstName,
    ...(user.lastName ? { lastName: user.lastName } : {}),
    ...(user.email ? { email: user.email } : {}),
    ...(user.phone ? { phone: { dialCode: user.phone.dialCode, number: user.phone.number, e164: user.phone.e164 } } : {}),
    roles: [...user.roles],
  }
}

/**
 * Public sign-up. Always creates a plain customer: the role is set here and
 * any role/status sent by the client was already stripped by validation.
 */
export async function registerCustomer(input: RegisterRequest): Promise<UserDocument> {
  if (await User.exists({ email: input.email })) throw authErrors.emailTaken()
  const passwordHash = await hashPassword(input.password)
  let user: UserDocument
  try {
    user = await User.create({
      firstName: input.firstName,
      ...(input.lastName ? { lastName: input.lastName } : {}),
      email: input.email,
      ...(input.phone ? { phone: input.phone } : {}),
      passwordHash,
      roles: ['customer'],
      status: 'active',
      providers: [{ provider: 'email' }],
    })
  } catch (err) {
    // Two sign-ups racing for the same email/phone: the unique index decides.
    if (isDuplicateKeyError(err)) {
      const fields = duplicateKeyFields(err)
      throw fields.some((f) => f.startsWith('phone')) ? authErrors.phoneTaken() : authErrors.emailTaken()
    }
    throw err
  }
  // No order linking here: the email address of a password sign-up is not verified, so
  // guest orders placed with it are NOT attached (they stay private to whoever placed them).
  return user
}

/**
 * Links unclaimed (guest) orders for the user's email — only when the account's email
 * address is verified (e.g. by Google). An unverified address proves nothing about who
 * placed those orders. A failure never blocks sign-up or sign-in.
 */
async function linkOrdersQuietly(user: UserDocument): Promise<void> {
  if (!user.email || !user.emailVerifiedAt) return
  try {
    await claimOrdersByEmail(user)
  } catch (err) {
    logger.warn('Could not link orders to the customer account', { userId: String(user._id), error: err instanceof Error ? err.message : String(err) })
  }
}

async function recordFailedLogin(user: UserDocument): Promise<void> {
  const updated = await User.findOneAndUpdate(
    { _id: user._id },
    { $inc: { failedLoginAttempts: 1 } },
    { returnDocument: 'after', projection: { failedLoginAttempts: 1 } }
  )
  if (updated && updated.failedLoginAttempts >= AUTH_LIMITS.maxFailedLogins) {
    await User.updateOne(
      { _id: user._id, failedLoginAttempts: { $gte: AUTH_LIMITS.maxFailedLogins } },
      { $set: { failedLoginAttempts: 0, lockedUntil: new Date(Date.now() + AUTH_LIMITS.lockoutMs) } }
    )
  }
}

/**
 * Checks email + password for a sign-in to the storefront or the Admin.
 * Wrong email and wrong password give the same answer; account state
 * (blocked, no admin role) is only revealed after a correct password.
 */
export async function verifyCredentials(email: string, password: string, scope: SessionScope): Promise<UserDocument> {
  const user = await User.findOne({ email }).select('+passwordHash')
  if (!user || !user.passwordHash) {
    await verifyAgainstDummy(password)
    throw authErrors.invalidCredentials()
  }
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) throw authErrors.locked(user.lockedUntil)

  const { ok, needsRehash } = await verifyPassword(user.passwordHash, password)
  if (!ok) {
    await recordFailedLogin(user)
    throw authErrors.invalidCredentials()
  }
  if (user.status !== 'active') throw authErrors.blocked()
  if (scope === 'admin' && !hasAdminAccess(user.roles)) throw authErrors.noAdminAccess()

  const now = new Date()
  await User.updateOne(
    { _id: user._id },
    {
      $set: { failedLoginAttempts: 0, lastLoginAt: now, ...(needsRehash ? { passwordHash: await hashPassword(password) } : {}) },
      $unset: { lockedUntil: 1 },
    }
  )
  user.lastLoginAt = now
  user.failedLoginAttempts = 0
  if (scope === 'customer') await linkOrdersQuietly(user)
  return user
}

/**
 * Checks the signed-in user's current password (e.g. before changing it). A
 * wrong password counts towards the account lockout, like a wrong sign-in.
 * False when the account has no password (Google / phone sign-in only).
 */
export async function checkCurrentPassword(userId: Types.ObjectId, password: string): Promise<'ok' | 'wrong' | 'no_password'> {
  const user = await User.findById(userId).select('+passwordHash')
  if (!user) throw authErrors.unauthenticated()
  if (!user.passwordHash) return 'no_password'
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) throw authErrors.locked(user.lockedUntil)
  const { ok } = await verifyPassword(user.passwordHash, password)
  if (!ok) {
    await recordFailedLogin(user)
    return 'wrong'
  }
  if (user.failedLoginAttempts > 0) await User.updateOne({ _id: user._id }, { $set: { failedLoginAttempts: 0 } })
  return 'ok'
}

/* ───────────── Google / Apple / phone sign-in (identity verified by Firebase) ───────────── */

export interface FirebaseSignInInput {
  /** Dial code the customer chose (needed to store a new phone account's number as dial code + number). */
  dialCode?: string
  /** Name for a new account (phone sign-ups; Google / Apple sign-ups without a name). Never changes an existing account's name. */
  firstName?: string
  lastName?: string
  /** Password of an existing account whose email / phone was never verified (proves ownership before linking). */
  password?: string
}

export interface FirebaseSignInResult {
  user: UserDocument
  created: boolean
}

/** Google, Apple and phone sign-in never open staff or admin accounts (those keep email + password only). */
function assertCustomerAccount(user: UserDocument): void {
  if (hasAdminAccess(user.roles)) throw authErrors.signInMethodNotAllowed()
}

/**
 * The email / phone stored on this account was never verified, so matching it
 * proves nothing about who created the account: the customer must also know
 * the account's password before the two are linked. Wrong passwords count
 * towards the same lockout as the sign-in form.
 */
async function confirmLinkPassword(user: UserDocument, password: string | undefined, method: FirebaseIdentity['provider']): Promise<void> {
  if (!user.passwordHash) throw authErrors.linkUnavailable(method)
  if (!password) throw authErrors.linkPasswordRequired(method)
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) throw authErrors.locked(user.lockedUntil)
  const { ok, needsRehash } = await verifyPassword(user.passwordHash, password)
  if (!ok) {
    await recordFailedLogin(user)
    throw authErrors.linkPasswordInvalid()
  }
  if (needsRehash) await User.updateOne({ _id: user._id }, { $set: { passwordHash: await hashPassword(password) } })
}

function newAccountName(input: FirebaseSignInInput, fromProvider?: string): { firstName: string; lastName?: string } {
  const [first, ...rest] = (fromProvider ?? '').split(/\s+/).filter(Boolean)
  const firstName = (input.firstName ?? first ?? '').trim().slice(0, 80)
  const lastName = (input.firstName ? (input.lastName ?? '') : rest.join(' ')).trim().slice(0, 80)
  if (!firstName) throw authErrors.profileRequired()
  return { firstName, ...(lastName ? { lastName } : {}) }
}

/** Splits a verified E.164 number into the dial code the customer chose and the national number. */
function phoneFromE164(e164: string, dialCode: string | undefined): { dialCode: string; number: string } {
  if (!dialCode || !e164.startsWith(dialCode)) throw authErrors.phoneMismatch()
  const number = e164.slice(dialCode.length)
  if (!/^\d{4,15}$/.test(number)) throw authErrors.phoneMismatch()
  return { dialCode, number }
}

/**
 * Signs an existing account in with a verified identity: re-checks the
 * account, records the method (and that the email / phone is now verified)
 * and links orders placed with a trusted email address.
 */
async function completeSignIn(user: UserDocument, identity: FirebaseIdentity, passwordConfirmed: boolean): Promise<UserDocument> {
  assertCustomerAccount(user)
  if (user.status !== 'active') throw authErrors.blocked()

  const now = new Date()
  const set: Record<string, unknown> = { lastLoginAt: now }
  if ((identity.provider === 'google' || identity.provider === 'apple') && identity.emailVerified && identity.email === user.email && !user.emailVerifiedAt) {
    set.emailVerifiedAt = now
  }
  if (identity.provider === 'phone' && identity.phoneE164 === user.phone?.e164 && !user.phoneVerifiedAt) set.phoneVerifiedAt = now
  if (passwordConfirmed) set.failedLoginAttempts = 0
  await User.updateOne({ _id: user._id }, { $set: set, ...(passwordConfirmed ? { $unset: { lockedUntil: 1 } } : {}) })

  if (!user.providers.some((p) => p.provider === identity.provider)) {
    const provider =
      identity.provider === 'google'
        ? { provider: 'google', providerUserId: identity.googleId, linkedAt: now }
        : identity.provider === 'apple'
          ? { provider: 'apple', providerUserId: identity.appleId, linkedAt: now }
          : { provider: 'phone', linkedAt: now }
    // Conditional, so two simultaneous sign-ins cannot link the same method twice.
    await User.updateOne({ _id: user._id, 'providers.provider': { $ne: identity.provider } }, { $push: { providers: provider } })
  }

  user.lastLoginAt = now
  if (set.emailVerifiedAt) user.emailVerifiedAt = now
  if (set.phoneVerifiedAt) user.phoneVerifiedAt = now
  // A confirmed password proves the account, not the email address: link by verified email only.
  await linkOrdersQuietly(user)
  return user
}

async function googleSignIn(identity: Extract<FirebaseIdentity, { provider: 'google' }>, input: FirebaseSignInInput): Promise<FirebaseSignInResult> {
  // 1. This Google account was used before.
  const linked = await User.findOne({ providers: { $elemMatch: { provider: 'google', providerUserId: identity.googleId } } }).select('+passwordHash')
  if (linked) return { user: await completeSignIn(linked, identity, false), created: false }

  if (!identity.email || !identity.emailVerified) throw authErrors.googleEmailUnverified()

  // 2. An account with the same email address.
  const byEmail = await User.findOne({ email: identity.email }).select('+passwordHash')
  if (byEmail) {
    assertCustomerAccount(byEmail)
    const connected = byEmail.providers.find((p) => p.provider === 'google')
    // Created a moment ago by a simultaneous sign-in with this same Google account.
    if (connected?.providerUserId === identity.googleId) return { user: await completeSignIn(byEmail, identity, false), created: false }
    // Another Google account is already connected to it.
    if (connected) throw authErrors.linkUnavailable('google')
    const verified = Boolean(byEmail.emailVerifiedAt)
    if (!verified) await confirmLinkPassword(byEmail, input.password, 'google')
    return { user: await completeSignIn(byEmail, identity, !verified), created: false }
  }

  // 3. A new customer, with the email address Google verified.
  const now = new Date()
  const user = await User.create({
    ...newAccountName(input, identity.name),
    email: identity.email,
    emailVerifiedAt: now,
    roles: ['customer'],
    status: 'active',
    providers: [{ provider: 'google', providerUserId: identity.googleId, linkedAt: now }],
    lastLoginAt: now,
  })
  await linkOrdersQuietly(user)
  return { user, created: true }
}

/**
 * Apple sign-in. The Apple ID (`sub`) is the identity: the email Apple shares
 * may be a private relay address and the name is sent on the first
 * authorization only, so neither is used to recognise a returning customer
 * and an existing name is never replaced.
 */
async function appleSignIn(identity: Extract<FirebaseIdentity, { provider: 'apple' }>, input: FirebaseSignInInput): Promise<FirebaseSignInResult> {
  // 1. This Apple ID was used before: the same customer, whatever email Apple shares now.
  const linked = await User.findOne({ providers: { $elemMatch: { provider: 'apple', providerUserId: identity.appleId } } }).select('+passwordHash')
  if (linked) return { user: await completeSignIn(linked, identity, false), created: false }

  // 2. An account already uses this email address. It is never merged on the
  //    email alone: its owner must confirm with that account's password.
  if (identity.email) {
    const byEmail = await User.findOne({ email: identity.email }).select('+passwordHash')
    if (byEmail) {
      assertCustomerAccount(byEmail)
      const connected = byEmail.providers.find((p) => p.provider === 'apple')
      // Created a moment ago by a simultaneous sign-in with this same Apple ID.
      if (connected?.providerUserId === identity.appleId) return { user: await completeSignIn(byEmail, identity, false), created: false }
      // Another Apple ID is already connected to it.
      if (connected) throw authErrors.linkUnavailable('apple')
      await confirmLinkPassword(byEmail, input.password, 'apple')
      return { user: await completeSignIn(byEmail, identity, true), created: false }
    }
  }

  // 3. A new customer. An account needs an email address or a phone number.
  if (!identity.email) throw authErrors.appleEmailMissing()
  const now = new Date()
  const user = await User.create({
    ...newAccountName(input, identity.name),
    email: identity.email,
    ...(identity.emailVerified ? { emailVerifiedAt: now } : {}),
    roles: ['customer'],
    status: 'active',
    providers: [{ provider: 'apple', providerUserId: identity.appleId, linkedAt: now }],
    lastLoginAt: now,
  })
  logger.info('Customer account created with Apple sign-in', { userId: String(user._id), privateRelay: identity.privateRelay })
  await linkOrdersQuietly(user)
  return { user, created: true }
}

async function phoneSignIn(identity: Extract<FirebaseIdentity, { provider: 'phone' }>, input: FirebaseSignInInput): Promise<FirebaseSignInResult> {
  const existing = await User.findOne({ 'phone.e164': identity.phoneE164 }).select('+passwordHash')
  if (existing) {
    assertCustomerAccount(existing)
    const verified = Boolean(existing.phoneVerifiedAt)
    if (!verified) await confirmLinkPassword(existing, input.password, 'phone')
    return { user: await completeSignIn(existing, identity, !verified), created: false }
  }

  const phone = phoneFromE164(identity.phoneE164, input.dialCode)
  const now = new Date()
  const user = await User.create({
    ...newAccountName(input),
    phone,
    phoneVerifiedAt: now,
    roles: ['customer'],
    status: 'active',
    providers: [{ provider: 'phone', linkedAt: now }],
    lastLoginAt: now,
  })
  return { user, created: true }
}

/**
 * Google / Apple / phone sign-in for the storefront. The identity was verified by
 * Firebase; this decides which customer it is:
 * - the same Google account / Apple ID / verified phone number as before → that account;
 * - Apple: an existing account with the same email → linked only after its
 *   password is confirmed (never merged on the email alone);
 * - an existing account with this (Google-verified) email or this phone number
 *   that was never verified → linked only after its password is confirmed;
 * - otherwise a new customer account (no duplicates: email, phone and Google
 *   account are unique in the database).
 * Staff and admin accounts are refused; blocked accounts get ACCOUNT_BLOCKED.
 */
export async function signInWithFirebase(identity: FirebaseIdentity, input: FirebaseSignInInput): Promise<FirebaseSignInResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      switch (identity.provider) {
        case 'google':
          return await googleSignIn(identity, input)
        case 'apple':
          return await appleSignIn(identity, input)
        case 'phone':
          return await phoneSignIn(identity, input)
      }
    } catch (err) {
      // Two first sign-ins racing: the unique indexes keep one account; the other attempt then finds it.
      if (!isDuplicateKeyError(err)) throw err
      if (attempt > 0) throw authErrors.linkUnavailable(identity.provider)
    }
  }
}
