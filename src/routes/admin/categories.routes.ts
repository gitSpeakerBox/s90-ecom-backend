import { Router } from 'express'
import { uploadImage } from '../../middleware/upload.js'
import { createCategory, deleteCategory, listAdminCategories, updateCategory } from '../../services/category.service.js'
import { imageStorageUnavailable } from '../../services/imageStorage.js'
import { categoryListQuerySchema, createCategorySchema, updateCategoryFieldsSchema, updateCategorySchema } from '../../validation/catalog.schemas.js'
import { bodyOf, param, type ProductAdminDeps } from './products.routes.js'

/**
 * /api/admin/categories — Admin › Categories. Mounted behind the admin session + CSRF checks.
 * Reading needs `products:read` (the product form lists categories); changes need `catalog:write`.
 * Create / update accept JSON, or multipart with the fields as JSON in `data` and an `image` file.
 */
export function createAdminCategoriesRouter({ auth, storage, storageConfigured }: ProductAdminDeps): Router {
  const router = Router()
  const read = auth.requirePermission('products:read')
  const write = auth.requirePermission('catalog:write')
  const needsStorage = (hasFile: boolean) => {
    if (hasFile && !storageConfigured) throw imageStorageUnavailable()
  }

  router.get('/', read, async (req, res) => {
    res.json({ data: await listAdminCategories(categoryListQuerySchema.parse(req.query)) })
  })

  router.post('/', write, uploadImage, async (req, res) => {
    needsStorage(Boolean(req.file))
    const input = createCategorySchema.parse(bodyOf(req))
    res.status(201).json({ data: await createCategory(input, req.file, storage) })
  })

  router.patch('/:id', write, uploadImage, async (req, res) => {
    needsStorage(Boolean(req.file))
    // With a new image file the other fields are optional.
    const input = (req.file ? updateCategoryFieldsSchema : updateCategorySchema).parse(bodyOf(req))
    res.json({ data: await updateCategory(param(req, 'id'), input, req.file, storage) })
  })

  router.delete('/:id', write, async (req, res) => {
    await deleteCategory(param(req, 'id'), storage)
    res.status(204).end()
  })

  return router
}
