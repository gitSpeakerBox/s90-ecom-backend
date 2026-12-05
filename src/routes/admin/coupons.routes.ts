import { Router } from 'express'
import { uploadImage } from '../../middleware/upload.js'
import { createCoupon, deleteCoupon, getAdminCoupon, listAdminCoupons, updateCoupon } from '../../services/coupon.service.js'
import { imageStorageUnavailable } from '../../services/imageStorage.js'
import { adminCouponListQuerySchema, createCouponSchema, updateCouponFieldsSchema, updateCouponSchema } from '../../validation/order.schemas.js'
import { bodyOf, param, type ProductAdminDeps } from './products.routes.js'

/**
 * /api/admin/coupons — Admin › Coupons (behind the admin session + CSRF checks).
 * Reading needs `dashboard:read`; changes need `coupons:write`.
 * Create: JSON, or multipart with the fields as JSON in `data` (no image is needed;
 * an `image` file is still accepted). Update: JSON, or multipart with an optional `image`.
 */
export function createAdminCouponsRouter({ auth, storage, storageConfigured }: ProductAdminDeps): Router {
  const router = Router()
  const read = auth.requirePermission('dashboard:read')
  const write = auth.requirePermission('coupons:write')
  const needsStorage = () => {
    if (!storageConfigured) throw imageStorageUnavailable()
  }

  router.get('/', read, async (req, res) => {
    res.json({ data: await listAdminCoupons(adminCouponListQuerySchema.parse(req.query)) })
  })

  router.get('/:id', read, async (req, res) => {
    res.json({ data: await getAdminCoupon(param(req, 'id')) })
  })

  router.post('/', write, uploadImage, async (req, res) => {
    if (req.file) needsStorage()
    const input = createCouponSchema.parse(bodyOf(req))
    res.status(201).json({ data: await createCoupon(input, req.file, storage) })
  })

  router.patch('/:id', write, uploadImage, async (req, res) => {
    if (req.file) needsStorage()
    const input = (req.file ? updateCouponFieldsSchema : updateCouponSchema).parse(bodyOf(req))
    res.json({ data: await updateCoupon(param(req, 'id'), input, req.file, storage) })
  })

  router.delete('/:id', write, async (req, res) => {
    await deleteCoupon(param(req, 'id'), storage)
    res.status(204).end()
  })

  return router
}
