import type { Types } from 'mongoose'
import { checkCurrentPassword } from '../auth/auth.service.js'
import { hashPassword } from '../auth/password.js'
import { revokeOtherSessions } from '../auth/session.service.js'
import { User, type UserDocument } from '../models/user.model.js'
import { toE164 } from '../models/shared.js'
import type { ChangePasswordRequest, UpdateProfileRequest } from '../types/dto/requests.js'
import type { AuthProvider } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { duplicateKeyFields, isDuplicateKeyError } from '../utils/mongoErrors.js'

/**
 * The signed-in customer's profile (Account › Profile):
 *   GET   /api/account/profile
 *   PATCH /api/account/profile   { firstName?, lastName?, phone? }
 *   POST  /api/account/password  { currentPassword, newPassword }
 *
 * The email address cannot be changed here (it identifies the account and its
 * orders; changing it needs a verified email flow, which requires an email
 * provider — not configured). Roles, status and sign-in methods are never
 * changed by these endpoints.
 */

export interface ProfileResponse {
  id: string
  firstName: string
  lastName?: string
  email?: string
  phone?: { dialCode: string; number: string; e164: string }
  createdAt?: string
  emailVerified: boolean
  phoneVerified: boolean
  signInMethods: AuthProvider[]
  /** False for accounts that only sign in with Google or a phone code. */
  hasPassword: boolean
}

function toProfile(user: UserDocument, hasPassword: boolean): ProfileResponse {
  return {
    id: String(user._id),
    firstName: user.firstName,
    ...(user.lastName ? { lastName: user.lastName } : {}),
    ...(user.email ? { email: user.email } : {}),
    ...(user.phone ? { phone: { dialCode: user.phone.dialCode, number: user.phone.number, e164: user.phone.e164 } } : {}),
    ...(user.createdAt ? { createdAt: user.createdAt.toISOString() } : {}),
    emailVerified: Boolean(user.email && user.emailVerifiedAt),
    phoneVerified: Boolean(user.phone && user.phoneVerifiedAt),
    signInMethods: [...new Set(user.providers.map((p) => p.provider))],
    hasPassword,
  }
}

async function hasPasswordOf(userId: Types.ObjectId): Promise<boolean> {
  return Boolean(await User.exists({ _id: userId, passwordHash: { $type: 'string' } }))
}

export async function getProfile(user: UserDocument): Promise<ProfileResponse> {
  return toProfile(user, await hasPasswordOf(user._id))
}

const phoneIssue = (message: string) => [{ path: 'phone', message }]

/**
 * Updates the name and phone number. `lastName: ''` removes the last name. The
 * phone number can be changed but not removed. An account that signs in with
 * its phone number (verified by SMS) keeps that number: changing it would need
 * a new SMS verification. A changed number is no longer "verified".
 */
export async function updateProfile(sessionUser: UserDocument, input: UpdateProfileRequest): Promise<ProfileResponse> {
  const user = await User.findById(sessionUser._id)
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue.')

  if (input.firstName !== undefined) user.firstName = input.firstName
  if (input.lastName !== undefined) user.set('lastName', input.lastName === '' ? undefined : input.lastName)
  if (input.phone) {
    const changed = !user.phone || user.phone.e164 !== toE164(input.phone)
    if (changed && user.providers.some((p) => p.provider === 'phone')) {
      throw new AppError(409, 'PHONE_CHANGE_NOT_ALLOWED', 'This account signs in with its phone number, so the number cannot be changed here.', phoneIssue('cannot be changed for an account that signs in with its phone number'))
    }
    if (changed) {
      user.set('phone', { dialCode: input.phone.dialCode, number: input.phone.number, e164: toE164(input.phone) })
      user.set('phoneVerifiedAt', undefined)
    }
  }

  try {
    await user.save()
  } catch (err) {
    if (isDuplicateKeyError(err) && duplicateKeyFields(err).some((f) => f.startsWith('phone'))) {
      throw new AppError(409, 'PHONE_TAKEN', 'An account with this phone number already exists.', phoneIssue('is already used by another account'))
    }
    throw err
  }
  return toProfile(user, await hasPasswordOf(user._id))
}

/**
 * Changes the password after checking the current one (a wrong one counts
 * towards the account lockout). The new password is hashed with Argon2id. Every
 * other session of the account is signed out; the current one stays.
 */
export async function changePassword(user: UserDocument, currentSessionId: Types.ObjectId, input: ChangePasswordRequest): Promise<void> {
  const check = await checkCurrentPassword(user._id, input.currentPassword)
  if (check === 'no_password') {
    throw new AppError(409, 'PASSWORD_NOT_SET', 'This account signs in with Google or a phone code and has no password to change.')
  }
  if (check === 'wrong') {
    throw new AppError(400, 'CURRENT_PASSWORD_INVALID', 'Your current password is incorrect.', [{ path: 'currentPassword', message: 'is incorrect' }])
  }
  const passwordHash = await hashPassword(input.newPassword)
  await User.updateOne({ _id: user._id }, { $set: { passwordHash, failedLoginAttempts: 0 }, $unset: { lockedUntil: 1 } })
  await revokeOtherSessions(user._id, currentSessionId)
}
