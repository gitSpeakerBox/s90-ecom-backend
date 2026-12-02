import { Router } from 'express'
import { uploadImage } from '../../middleware/upload.js'
import { createBanner, deleteBanner, listAdminBanners, updateBanner } from '../../services/banner.service.js'
import { imageStorageUnavailable } from '../../services/imageStorage.js'
import { bannerListQuerySchema, createBannerSchema, updateBannerFieldsSchema, updateBannerSchema } from '../../validation/catalog.schemas.js'
import { bodyOf, param, type ProductAdminDeps } from './products.routes.js'

/**
 * /api/admin/banners — Admin › Hero Banners and Sub Banners (behind the admin session + CSRF checks).
 * Reading needs `dashboard:read`; changes need `catalog:write`.
 * Create: multipart with the fields as JSON in `data` and the `image` file (required).
 * Update: JSON, or multipart with an optional new `image`.
 */
export function createAdminBannersRouter({ auth, storage, storageConfigured }: ProductAdminDeps): Router {
  const router = Router()
  const read = auth.requirePermission('dashboard:read')
  const write = auth.requirePermission('catalog:write')
  const needsStorage = () => {
    if (!storageConfigured) throw imageStorageUnavailable()
  }

  router.get('/', read, async (req, res) => {
    res.json({ data: await listAdminBanners(bannerListQuerySchema.parse(req.query)) })
  })

  router.post('/', write, uploadImage, async (req, res) => {
    needsStorage()
    const input = createBannerSchema.parse(bodyOf(req))
    res.status(201).json({ data: await createBanner(input, req.file, storage) })
  })

  router.patch('/:id', write, uploadImage, async (req, res) => {
    if (req.file) needsStorage()
    const input = (req.file ? updateBannerFieldsSchema : updateBannerSchema).parse(bodyOf(req))
    res.json({ data: await updateBanner(param(req, 'id'), input, req.file, storage) })
  })

  router.delete('/:id', write, async (req, res) => {
    await deleteBanner(param(req, 'id'), storage)
    res.status(204).end()
  })

  return router
}
