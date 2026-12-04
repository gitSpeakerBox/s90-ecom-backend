import { Router } from 'express'
import { uploadImage } from '../../middleware/upload.js'
import { createBadge, deleteBadge, listAdminBadges, updateBadge } from '../../services/badge.service.js'
import { imageStorageUnavailable } from '../../services/imageStorage.js'
import { createBadgeSchema, updateBadgeFieldsSchema, updateBadgeSchema } from '../../validation/catalog.schemas.js'
import { bodyOf, param, type ProductAdminDeps } from './products.routes.js'

/**
 * /api/admin/badges — Admin › Badges (behind the admin session + CSRF checks).
 * Reading needs `products:read` (the product form lists badges); changes need `catalog:write`.
 * Create / update: JSON, or multipart with the fields as JSON in `data` and an
 * optional `image` file (a sponsor badge must have one).
 */
export function createAdminBadgesRouter({ auth, storage, storageConfigured }: ProductAdminDeps): Router {
  const router = Router()
  const read = auth.requirePermission('products:read')
  const write = auth.requirePermission('catalog:write')
  const needsStorage = () => {
    if (!storageConfigured) throw imageStorageUnavailable()
  }

  router.get('/', read, async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ data: await listAdminBadges() })
  })

  router.post('/', write, uploadImage, async (req, res) => {
    if (req.file) needsStorage()
    const input = createBadgeSchema.parse(bodyOf(req))
    res.status(201).json({ data: await createBadge(input, req.file, storage) })
  })

  router.patch('/:id', write, uploadImage, async (req, res) => {
    if (req.file) needsStorage()
    const input = (req.file ? updateBadgeFieldsSchema : updateBadgeSchema).parse(bodyOf(req))
    res.json({ data: await updateBadge(param(req, 'id'), input, req.file, storage) })
  })

  router.delete('/:id', write, async (req, res) => {
    res.json({ data: await deleteBadge(param(req, 'id'), storage) })
  })

  return router
}
