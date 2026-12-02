import { Router, type Request } from 'express'
import type { AuthMiddleware } from '../../middleware/auth.js'
import { uploadImage, uploadImages } from '../../middleware/upload.js'
import { imageStorageUnavailable, type ImageStorage, type UploadFile } from '../../services/imageStorage.js'
import {
  addProductImages,
  createProduct,
  deleteProduct,
  getAdminProduct,
  listAdminProducts,
  removeProductImage,
  reorderProductImages,
  replaceProductImage,
  setProductStatus,
  setVariantAvailability,
  updateProduct,
} from '../../services/product.service.js'
import { AppError } from '../../utils/AppError.js'
import {
  adminProductListQuerySchema,
  createProductSchema,
  imageOrderSchema,
  imageReferenceSchema,
  productStatusUpdateSchema,
  updateProductSchema,
  variantAvailabilitySchema,
} from '../../validation/product.schemas.js'

export interface ProductAdminDeps {
  auth: AuthMiddleware
  storage: ImageStorage
  storageConfigured: boolean
}

/** Route parameter as a string (always present on the routes that use it). */
export function param(req: Request, name: string): string {
  const value = req.params[name]
  return typeof value === 'string' ? value : ''
}

function filesOf(req: Request): UploadFile[] {
  return Array.isArray(req.files) ? req.files : []
}

/** JSON body, or — for multipart requests with images — the JSON in the `data` field. */
export function bodyOf(req: Request): unknown {
  if (!req.is('multipart/form-data')) return req.body
  const data: unknown = (req.body as Record<string, unknown> | undefined)?.data
  if (typeof data !== 'string') throw AppError.badRequest('Send the product fields as JSON in the "data" field.')
  try {
    return JSON.parse(data)
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'The "data" field is not valid JSON.')
  }
}

/**
 * /api/admin/products — mounted behind the admin session + CSRF checks.
 * Reading needs `products:read`; every change needs `products:write`
 * (admins and staff, per ROLE_PERMISSIONS).
 */
export function createAdminProductsRouter({ auth, storage, storageConfigured }: ProductAdminDeps): Router {
  const router = Router()
  const read = auth.requirePermission('products:read')
  const write = auth.requirePermission('products:write')
  const needsStorage = () => {
    if (!storageConfigured) throw imageStorageUnavailable()
  }

  router.get('/', read, async (req, res) => {
    res.json(await listAdminProducts(adminProductListQuerySchema.parse(req.query)))
  })

  router.get('/slug/:slug', read, async (req, res) => {
    res.json({ data: await getAdminProduct({ slug: param(req, 'slug') }) })
  })

  router.get('/:id', read, async (req, res) => {
    res.json({ data: await getAdminProduct({ id: param(req, 'id') }) })
  })

  router.post('/', write, uploadImages, async (req, res) => {
    const files = filesOf(req)
    if (files.length) needsStorage()
    const input = createProductSchema.parse(bodyOf(req))
    res.status(201).json({ data: await createProduct(input, files, storage) })
  })

  router.patch('/:id', write, async (req, res) => {
    res.json({ data: await updateProduct(param(req, 'id'), updateProductSchema.parse(req.body)) })
  })

  router.delete('/:id', write, async (req, res) => {
    await deleteProduct(param(req, 'id'), storage)
    res.status(204).end()
  })

  router.patch('/:id/status', write, async (req, res) => {
    const { status } = productStatusUpdateSchema.parse(req.body)
    res.json({ data: await setProductStatus(param(req, 'id'), status) })
  })

  router.patch('/:id/variants/:size', write, async (req, res) => {
    const { isAvailable } = variantAvailabilitySchema.parse(req.body)
    res.json({ data: await setVariantAvailability(param(req, 'id'), param(req, 'size'), isAvailable) })
  })

  router.post('/:id/images', write, (_req, _res, next) => (needsStorage(), next()), uploadImages, async (req, res) => {
    res.status(201).json({ data: await addProductImages(param(req, 'id'), filesOf(req), storage) })
  })

  router.put('/:id/images', write, (_req, _res, next) => (needsStorage(), next()), uploadImage, async (req, res) => {
    const { publicId } = imageReferenceSchema.parse(req.body)
    res.json({ data: await replaceProductImage(param(req, 'id'), publicId, req.file, storage) })
  })

  router.delete('/:id/images', write, async (req, res) => {
    needsStorage()
    const { publicId } = imageReferenceSchema.parse(req.query)
    res.json({ data: await removeProductImage(param(req, 'id'), publicId, storage) })
  })

  router.patch('/:id/images/order', write, async (req, res) => {
    const { publicIds } = imageOrderSchema.parse(req.body)
    res.json({ data: await reorderProductImages(param(req, 'id'), publicIds) })
  })

  return router
}
