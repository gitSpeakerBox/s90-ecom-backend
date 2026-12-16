import { revokeUserSessions } from '../auth/session.service.js'
import { User } from '../models/user.model.js'
import type { AuthProvider, UserRole, UserStatus } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'

/**
 * Admin › Users: the accounts stored in the `users` collection (the same
 * collection registration and sign-in use), and customer blocking.
 */

export interface AdminUserResponse {
  id: string
  name: string
  firstName: string
  lastName?: string
  email: string | null
  phone: { dialCode: string; number: string } | null
  roles: UserRole[]
  status: UserStatus
  /** Linked sign-in methods (email/password, phone, Google). */
  signInMethods: AuthProvider[]
  createdAt: string | null
  lastLoginAt: string | null
}

const STAFF_ROLES: UserRole[] = ['staff', 'admin']
/** Upper bound for one listing (the Admin pages through the list itself). */
export const LIST_LIMIT = 5000

interface LeanUser {
  _id: { toString(): string }
  firstName: string
  lastName?: string
  email?: string
  phone?: { dialCode: string; number: string }
  roles: UserRole[]
  status: UserStatus
  providers?: { provider: AuthProvider }[]
  createdAt?: Date
  lastLoginAt?: Date
}

function toAdminUser(u: LeanUser): AdminUserResponse {
  return {
    id: u._id.toString(),
    name: [u.firstName, u.lastName].filter(Boolean).join(' '),
    firstName: u.firstName,
    ...(u.lastName ? { lastName: u.lastName } : {}),
    email: u.email ?? null,
    phone: u.phone ? { dialCode: u.phone.dialCode, number: u.phone.number } : null,
    roles: [...u.roles],
    status: u.status,
    signInMethods: [...new Set((u.providers ?? []).map((p) => p.provider))],
    createdAt: u.createdAt ? u.createdAt.toISOString() : null,
    lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
  }
}

/**
 * Customers: every account with the `customer` role and no staff/admin role
 * (newest first). Staff: accounts with a staff or admin role.
 */
/**
 * Admin › Users, newest first. Without `page`/`limit` the newest LIST_LIMIT
 * accounts (the Users page's list); `pagination.total` tells whether there are more.
 */
export async function listAdminUsers(
  kind: 'customers' | 'staff',
  page = 1,
  limit = LIST_LIMIT
): Promise<{ data: AdminUserResponse[]; pagination: { page: number; limit: number; total: number; totalPages: number } }> {
  const filter = kind === 'customers' ? { roles: { $in: ['customer' as UserRole], $nin: STAFF_ROLES } } : { roles: { $in: STAFF_ROLES } }
  const [docs, total] = await Promise.all([
    User.find(filter)
      .select('firstName lastName email phone roles status providers createdAt lastLoginAt')
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<LeanUser[]>(),
    User.countDocuments(filter),
  ])
  return { data: docs.map(toAdminUser), pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } }
}

/**
 * Blocks or unblocks a customer account (staff and admin accounts are not
 * managed here).
 * - Blocking takes effect immediately: every storefront request checks the
 *   account status and a blocked account gets 403 ACCOUNT_BLOCKED (sign-in,
 *   session restore, account and order APIs). Its storefront sessions are kept
 *   only so the browser can be told the account is blocked; they give no access.
 * - Unblocking deletes those sessions, so the customer signs in again normally.
 */
export async function setCustomerStatus(id: string, status: UserStatus): Promise<AdminUserResponse> {
  const user = /^[a-f\d]{24}$/i.test(id) ? await User.findById(id) : null
  if (!user) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.')
  if (!user.roles.includes('customer') || user.roles.some((r) => STAFF_ROLES.includes(r))) {
    throw new AppError(409, 'NOT_A_CUSTOMER', 'Only customer accounts can be blocked or unblocked here.')
  }
  const previous = user.status
  if (previous !== status) {
    user.status = status
    await user.save()
  }
  // Admin-scope sessions never exist for customers; remove any defensively when blocking.
  if (status === 'blocked') await revokeUserSessions(user._id, 'admin')
  if (status === 'active' && previous === 'blocked') await revokeUserSessions(user._id, 'customer')
  return toAdminUser(user.toObject() as unknown as LeanUser)
}
