import { Types } from 'mongoose'
import { Banner } from '../models/banner.model.js'
import { Category, type CategoryDocument } from '../models/category.model.js'
import { Product } from '../models/product.model.js'
import type { ImageAsset } from '../types/common.js'
import type { CategoryDoc } from '../types/documents.js'
import type { CategoryListQuery, CreateCategoryRequest, UpdateCategoryRequest } from '../types/dto/requests.js'
import type { CategoryResponse } from '../types/dto/responses.js'
import { LIMITS } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { duplicateKeyFields, isDuplicateKeyError } from '../utils/mongoErrors.js'
import { destroyQuietly, type ImageStorage } from './imageStorage.js'

/**
 * Categories (Admin › Categories, storefront menus and collection pages).
 * One collection for jerseys and shoes; products reference categories by ID.
 * Categories have no image (names, type, status and menu order only).
 */

export type AdminCategoryResponse = CategoryResponse & { productCount: number }

const categoryNotFound = () => new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found.')

function conflictFromDuplicate(err: unknown): AppError | null {
  if (!isDuplicateKeyError(err)) return null
  const fields = duplicateKeyFields(err).join(' ')
  if (fields.includes('slug')) return new AppError(409, 'CATEGORY_SLUG_TAKEN', 'Another category already uses this slug.', { fields: ['slug'] })
  if (fields.includes('name.ar') || fields.includes('name_ar')) {
    return new AppError(409, 'CATEGORY_NAME_TAKEN', 'A category of this type already has this Arabic name.', [{ path: 'name.ar', message: 'is already used by another category of this type' }])
  }
  return new AppError(409, 'CATEGORY_NAME_TAKEN', 'A category of this type already has this name.', [{ path: 'name.en', message: 'is already used by another category of this type' }])
}

function toResponse(doc: CategoryDoc & { _id: Types.ObjectId }, productCount?: number): CategoryResponse | AdminCategoryResponse {
  const { _id, ...rest } = doc
  const json = JSON.parse(JSON.stringify({ id: String(_id), ...rest })) as CategoryResponse
  return productCount === undefined ? json : { ...json, productCount }
}

/** URL slug from the English name ("Away Kits" → "away-kits"), made unique. */
async function uniqueSlug(name: string, excludeId?: Types.ObjectId): Promise<string> {
  const base =
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, LIMITS.slugMax - 4)
      .replace(/-+$/, '') || 'category'
  const notSelf = excludeId ? { _id: { $ne: excludeId } } : {}
  let slug = base
  for (let i = 2; await Category.exists({ slug, ...notSelf }); i++) slug = `${base}-${i}`
  return slug
}

const productCountsFor = async (ids: Types.ObjectId[]): Promise<Map<string, number>> => {
  const rows = await Product.aggregate<{ _id: Types.ObjectId; count: number }>([
    { $match: { categoryIds: { $in: ids } } },
    { $unwind: '$categoryIds' },
    { $match: { categoryIds: { $in: ids } } },
    { $group: { _id: '$categoryIds', count: { $sum: 1 } } },
  ])
  return new Map(rows.map((r) => [String(r._id), r.count]))
}

const SORT = { type: 1, menuOrder: 1, 'name.en': 1 } as const

/** Storefront: active categories only (menus, collection pages, filters). */
export async function listStorefrontCategories(query: CategoryListQuery): Promise<CategoryResponse[]> {
  const filter = { isActive: true, ...(query.type ? { type: query.type } : {}), ...(query.menu ? { showInMenu: true } : {}) }
  const docs = await Category.find(filter).sort(SORT).lean()
  return docs.map((d) => toResponse(d))
}

/** Admin: every category with the number of products assigned to it. */
export async function listAdminCategories(query: CategoryListQuery): Promise<AdminCategoryResponse[]> {
  const docs = await Category.find(query.type ? { type: query.type } : {}).sort(SORT).lean()
  const counts = await productCountsFor(docs.map((d) => d._id))
  return docs.map((d) => toResponse(d, counts.get(String(d._id)) ?? 0) as AdminCategoryResponse)
}

async function loadCategory(id: string): Promise<CategoryDocument> {
  const category = /^[a-f\d]{24}$/i.test(id) ? await Category.findById(id) : null
  if (!category) throw categoryNotFound()
  return category
}

async function respond(doc: CategoryDocument): Promise<AdminCategoryResponse> {
  const counts = await productCountsFor([doc._id])
  return toResponse(doc.toObject(), counts.get(String(doc._id)) ?? 0) as AdminCategoryResponse
}

async function save(doc: CategoryDocument): Promise<CategoryDocument> {
  try {
    return await doc.save()
  } catch (err) {
    throw conflictFromDuplicate(err) ?? err
  }
}

const publicIdOf = (image: ImageAsset | undefined) => (image?.publicId ? [image.publicId] : [])

/** Creates a category (no image). */
export async function createCategory(input: CreateCategoryRequest): Promise<AdminCategoryResponse> {
  const slug = input.slug ?? (await uniqueSlug(input.name.en))
  const category = new Category({ ...input, slug, parentId: input.parentId ?? null })
  return respond(await save(category))
}

/**
 * Updates a category. The type cannot change while products are assigned
 * (they would no longer match their category's type).
 */
export async function updateCategory(id: string, input: Partial<UpdateCategoryRequest>): Promise<AdminCategoryResponse> {
  const category = await loadCategory(id)
  if (input.type && input.type !== category.type) {
    const assigned = await Product.countDocuments({ categoryIds: category._id })
    if (assigned > 0) {
      throw new AppError(409, 'CATEGORY_IN_USE', `${assigned} product(s) are in this category; move them to another category before changing its type.`, [
        { path: 'type', message: 'cannot change while products are assigned' },
      ])
    }
  }
  for (const [key, value] of Object.entries(input)) if (value !== undefined) category.set(key, value)
  await save(category)
  return respond(category)
}

/**
 * Deletes a category from MongoDB. Refused while any product uses it (products
 * are never changed here), while a banner links to it, or while it has
 * sub-categories. An image saved on a
 * category before images were removed is deleted from Cloudinary with it.
 */
export async function deleteCategory(id: string, storage: ImageStorage): Promise<void> {
  const category = await loadCategory(id)
  const assigned = await Product.countDocuments({ categoryIds: category._id })
  if (assigned > 0) {
    throw new AppError(409, 'CATEGORY_IN_USE', `This category is assigned to ${assigned} product${assigned === 1 ? '' : 's'}. Reassign ${assigned === 1 ? 'that product' : 'those products'} to another category first, then delete it.`, { productCount: assigned })
  }
  const banners = await Banner.countDocuments({ categoryId: category._id })
  if (banners > 0) {
    throw new AppError(409, 'CATEGORY_IN_USE', `This category is linked to ${banners} banner${banners === 1 ? '' : 's'}. Link ${banners === 1 ? 'that banner' : 'those banners'} to another category (Hero / Sub Banners) first, then delete it.`, { bannerCount: banners })
  }
  if (await Category.exists({ parentId: category._id })) {
    throw new AppError(409, 'CATEGORY_HAS_CHILDREN', 'This category has sub-categories; delete or move them first.')
  }
  await Category.deleteOne({ _id: category._id })
  await destroyQuietly(storage, publicIdOf(category.toObject().image))
}
