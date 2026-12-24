import { Router } from 'express'
import { uploadReelMedia } from '../../middleware/upload.js'
import { imageStorageUnavailable } from '../../services/imageStorage.js'
import { createReel, deleteReel, listAdminReels, updateReel } from '../../services/reel.service.js'
import { createReelSchema, updateReelFieldsSchema, updateReelSchema } from '../../validation/reel.schemas.js'
import { bodyOf, param, type ProductAdminDeps } from './products.routes.js'

/**
 * /api/admin/reels — Admin › Reels Management (behind the admin session + CSRF checks).
 * Reading needs `dashboard:read`; changes need `catalog:write`.
 * Create: multipart with `{ category, isActive? }` as JSON in `data` and one `media` file (image or video, required);
 * several files are uploaded as several requests.
 * Update: JSON, or multipart with an optional new `media` file.
 */
export function createAdminReelsRouter({ auth, storage, storageConfigured }: ProductAdminDeps): Router {
  const router = Router()
  const read = auth.requirePermission('dashboard:read')
  const write = auth.requirePermission('catalog:write')
  const needsStorage = () => {
    if (!storageConfigured) throw imageStorageUnavailable()
  }

  router.get('/', read, async (_req, res) => {
    res.json({ data: await listAdminReels() })
  })

  router.post('/', write, uploadReelMedia, async (req, res) => {
    needsStorage()
    const input = createReelSchema.parse(bodyOf(req))
    res.status(201).json({ data: await createReel(input, req.file, storage) })
  })

  router.patch('/:id', write, uploadReelMedia, async (req, res) => {
    if (req.file) needsStorage()
    const input = (req.file ? updateReelFieldsSchema : updateReelSchema).parse(bodyOf(req))
    res.json({ data: await updateReel(param(req, 'id'), input, req.file, storage) })
  })

  router.delete('/:id', write, async (req, res) => {
    await deleteReel(param(req, 'id'), storage)
    res.status(204).end()
  })

  return router
}
