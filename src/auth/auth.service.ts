import { User, type UserDocument } from '../models/user.model.js'
import type { CurrentUserResponse } from '../types/dto/responses.js'
import type { RegisterRequest } from '../types/dto/requests.js'
import { ADMIN_ROLES, AUTH_LIMITS, ROLE_PERMISSIONS, type AdminPermission, type AdminRole, type SessionScope, type UserRole } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { duplicateKeyFields, isDuplicateKeyError } from '../utils/mongoErrors.js'
import { hashPassword, verifyAgainstDummy, verifyPassword } from './password.js'
import { claimOrdersByEmail } from '../services/account.service.js'
import { logger } from '../utils/logger.js'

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
  // Orders already placed for this email (e.g. Admin Manual Orders) become the new account's.
  await linkOrdersQuietly(user)
  return user
}

/** Links unclaimed orders for the user's email; a failure never blocks sign-up or sign-in (orders still match by email). */
async function linkOrdersQuietly(user: UserDocument): Promise<void> {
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
