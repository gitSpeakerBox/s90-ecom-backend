import { Router } from 'express'
import { createCategory, deleteCategory, listAdminCategories, updateCategory } from '../../services/category.service.js'
import { categoryListQuerySchema, createCategorySchema, updateCategorySchema } from '../../validation/catalog.schemas.js'
import { param, type ProductAdminDeps } from './products.routes.js'

/**
 * /api/admin/categories — Admin › Categories. Mounted behind the admin session + CSRF checks.
 * Reading needs `products:read` (the product form lists categories); changes need `catalog:write`.
 * Create / update take JSON (categories have no image).
 */
export function createAdminCategoriesRouter({ auth, storage }: ProductAdminDeps): Router {
  const router = Router()
  const read = auth.requirePermission('products:read')
  const write = auth.requirePermission('catalog:write')

  router.get('/', read, async (req, res) => {
    res.json({ data: await listAdminCategories(categoryListQuerySchema.parse(req.query)) })
  })

  router.post('/', write, async (req, res) => {
    const input = createCategorySchema.parse(req.body ?? {})
    res.status(201).json({ data: await createCategory(input) })
  })

  router.patch('/:id', write, async (req, res) => {
    const input = updateCategorySchema.parse(req.body ?? {})
    res.json({ data: await updateCategory(param(req, 'id'), input) })
  })

  router.delete('/:id', write, async (req, res) => {
    await deleteCategory(param(req, 'id'), storage)
    res.status(204).end()
  })

  return router
}
