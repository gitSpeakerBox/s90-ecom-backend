import { Router } from 'express'
import { z } from 'zod'
import type { AuthMiddleware } from '../../middleware/auth.js'
import { LIST_LIMIT, listAdminUsers, setCustomerStatus } from '../../services/user.service.js'
import { USER_STATUSES } from '../../types/enums.js'
import { param } from './products.routes.js'

const listQuerySchema = z.object({
  kind: z.enum(['customers', 'staff']).default('customers'),
  // Optional paging (the Users page loads the default list without it).
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT).default(LIST_LIMIT),
})
const statusBodySchema = z.object({ status: z.enum(USER_STATUSES) }).strict()

/**
 * /api/admin/users — Admin › Users. Mounted behind the admin session + CSRF checks.
 * GET    /?kind=customers|staff   accounts from the `users` collection (`customers:read`)
 * PATCH  /:id/status { status }   block / unblock a customer (`users:manage`, admin role)
 */
export function createAdminUsersRouter(auth: AuthMiddleware): Router {
  const router = Router()

  router.get('/', auth.requirePermission('customers:read'), async (req, res) => {
    const { kind, page, limit } = listQuerySchema.parse(req.query)
    res.set('Cache-Control', 'no-store').json(await listAdminUsers(kind, page, limit))
  })

  router.patch('/:id/status', auth.requirePermission('users:manage'), async (req, res) => {
    const { status } = statusBodySchema.parse(req.body ?? {})
    res.json({ data: await setCustomerStatus(param(req, 'id'), status) })
  })

  return router
}
