import mongoose, { Types, type ClientSession, type QueryFilter, type SortOrder } from 'mongoose'
import { runInTransaction } from '../db/transaction.js'
import { Badge } from '../models/badge.model.js'
import { Category } from '../models/category.model.js'
import { Product, type ProductDocument } from '../models/product.model.js'
import { Wishlist } from '../models/wishlist.model.js'
import type { ImageAsset } from '../types/common.js'
import type { BadgeDoc, CategoryDoc, PricedOption, ProductCustomizationDoc, ProductDoc } from '../types/documents.js'
import type { AdminProductListQuery, CreateProductRequest, ProductListQuery, UpdateProductRequest } from '../types/dto/requests.js'
import type {
  BadgeSummary,
  CategorySummary,
  PaginatedResponse,
  ProductCardResponse,
  ProductDetailResponse,
  ProductResponse,
} from '../types/dto/responses.js'
import { CLOTHES_SIZES, LIMITS, type ProductGender, type ProductStatus, type ProductType } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { cached } from '../utils/cache.js'
import { sizedImage, sizedImageUrl } from '../utils/imageUrl.js'
import { duplicateKeyFields, isDuplicateKeyError } from '../utils/mongoErrors.js'
import { assertValidImages, destroyQuietly, uploadAll, type ImageStorage, type UploadFile } from './imageStorage.js'

/**
 * Product management: catalogue queries (storefront + Admin), CRUD, status,
 * size availability and Cloudinary images. Stock is unlimited — nothing here
 * counts or deducts quantities.
 */

const IMAGE_FOLDER = 'products'

/* ───────────── Errors ───────────── */

const productNotFound = () => new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found.')
const imageNotFound = () => new AppError(404, 'IMAGE_NOT_FOUND', 'This image does not belong to the product.')

function conflictFromDuplicate(err: unknown): AppError | null {
  if (!isDuplicateKeyError(err)) return null
  const fields = duplicateKeyFields(err)
  if (fields.some((f) => f.startsWith('variants'))) return variantSkuTaken()
  if (fields.includes('sku')) return skuTaken()
  if (fields.includes('slug')) return slugTaken()
  return null
}
const slugTaken = () => new AppError(409, 'SLUG_TAKEN', 'Another product already uses this slug.', { fields: ['slug'] })
const skuTaken = () => new AppError(409, 'SKU_TAKEN', 'Another product already uses this SKU.', { fields: ['sku'] })
const variantSkuTaken = () => new AppError(409, 'VARIANT_SKU_TAKEN', 'A size SKU is already used by another product.', { fields: ['variants.sku'] })

const sessionOption = (session: ClientSession | null) => (session ? { session } : {})

/* ───────────── JSON mapping ───────────── */

type Lean<T> = T & { _id: Types.ObjectId }

/** ObjectIds and Dates become strings, exactly as in API responses (`Jsonify`). */
function toJson<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function withId<T>(doc: Lean<object>): T {
  const { _id, ...rest } = doc
  return toJson<T>({ id: String(_id), ...rest })
}

function toBadgeSummary(badge: Lean<BadgeDoc>): BadgeSummary {
  return toJson<BadgeSummary>({
    id: String(badge._id),
    type: badge.type,
    name: badge.name,
    // Storefront delivery size (the stored original is unchanged).
    ...(badge.image ? { image: sizedImage(badge.image, 'thumb') } : {}),
    price: badge.price,
    style: badge.style,
  })
}

function toCategorySummary(category: Lean<CategoryDoc>): CategorySummary {
  return { id: String(category._id), slug: category.slug, name: toJson(category.name), type: category.type }
}

type PopulatedProduct = Omit<Lean<ProductDoc>, 'badgeIds' | 'categoryIds'> & {
  badgeIds: Lean<BadgeDoc>[]
  categoryIds: Lean<CategoryDoc>[]
}

function toCard(p: Omit<PopulatedProduct, 'categoryIds'>): ProductCardResponse {
  const card: ProductCardResponse = {
    id: String(p._id),
    slug: p.slug,
    type: p.type,
    name: toJson(p.name),
    price: p.price,
    currency: p.currency,
    availableSizes: p.variants.filter((v) => v.isAvailable).map((v) => v.size),
    isFeatured: p.isFeatured,
    badges: p.badgeIds.map(toBadgeSummary),
  }
  if (p.team) card.team = p.team
  if (p.brand) card.brand = p.brand
  if (p.originalPrice !== undefined && p.originalPrice !== null) card.originalPrice = p.originalPrice
  if (p.images[0]) card.image = sizedImageUrl(p.images[0].url, 'card')
  return card
}

/**
 * Jersey options with the defaults for products saved before an option existed
 * (lean queries skip schema defaults): Stadium on, every paid option off.
 */
export function normalizeCustomization(c: Partial<ProductCustomizationDoc> | undefined): ProductCustomizationDoc {
  const off = { enabled: false, price: 0 }
  return {
    nameNumber: c?.nameNumber ?? off,
    stadium: { enabled: c?.stadium?.enabled !== false },
    authenticVersion: c?.authenticVersion ?? off,
    shorts: c?.shorts ?? off,
    track: c?.track ?? off,
  }
}

/** Customer-facing options: disabled options are reported as off with no price. */
function storefrontCustomization(type: ProductType, c: Partial<ProductCustomizationDoc> | undefined): ProductCustomizationDoc {
  const all = normalizeCustomization(c)
  const show = (o: PricedOption) => (type === 'jersey' && o.enabled ? { enabled: true, price: o.price } : { enabled: false, price: 0 })
  return {
    nameNumber: show(all.nameNumber),
    stadium: { enabled: type === 'jersey' && all.stadium.enabled },
    authenticVersion: show(all.authenticVersion),
    shorts: show(all.shorts),
    track: show(all.track),
  }
}

function toDetail(p: PopulatedProduct): ProductDetailResponse {
  const { badgeIds, categoryIds, ...rest } = p
  return {
    ...withId<Omit<ProductResponse, 'categoryIds' | 'badgeIds'>>(
      Object.assign({ ...rest }, { customization: storefrontCustomization(p.type, p.customization), images: p.images.map((image) => sizedImage(image, 'detail')) })
    ),
    categories: categoryIds.map(toCategorySummary),
    badges: badgeIds.map(toBadgeSummary),
  }
}

export function toProductResponse(doc: ProductDocument): ProductResponse {
  return withId<ProductResponse>(doc.toObject())
}

/* ───────────── Listing ───────────── */

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const exactInsensitive = (values: string[]) => values.map((v) => new RegExp(`^${escapeRegex(v)}$`, 'i'))

const SORTS: Record<ProductListQuery['sort'], Record<string, SortOrder>> = {
  featured: { isFeatured: -1, createdAt: -1, _id: -1 },
  newest: { createdAt: -1, _id: -1 },
  'price-asc': { price: 1, _id: 1 },
  'price-desc': { price: -1, _id: -1 },
}

/** The category and all its sub-categories (storefront: active ones only). Empty when the category does not exist. */
async function categoryWithDescendants(idOrSlug: string, activeOnly: boolean): Promise<Types.ObjectId[]> {
  if (activeOnly) return activeCategoryWithDescendants(idOrSlug)
  const byId = Types.ObjectId.isValid(idOrSlug) && /^[a-f\d]{24}$/i.test(idOrSlug)
  const root = await Category.findOne({ ...(byId ? { _id: idOrSlug } : { slug: idOrSlug }), ...(activeOnly ? { isActive: true } : {}) })
    .select('_id type')
    .lean()
  if (!root) return []
  const all = await Category.find({ type: root.type, ...(activeOnly ? { isActive: true } : {}) })
    .select('_id parentId')
    .lean()
  const ids = [root._id]
  for (let i = 0; i < ids.length; i++) {
    const parent = String(ids[i])
    for (const c of all) if (c.parentId && String(c.parentId) === parent && !ids.some((id) => id.equals(c._id))) ids.push(c._id)
  }
  return ids
}

async function buildFilter(query: ProductListQuery | AdminProductListQuery, storefront: boolean): Promise<QueryFilter<ProductDoc> | null> {
  const and: QueryFilter<ProductDoc>[] = []
  if (storefront) {
    // Customers only ever see products on sale with at least one size available.
    and.push({ status: 'active', 'variants.isAvailable': true })
  } else if ('status' in query && query.status) {
    and.push({ status: query.status })
  }
  if (query.type) and.push({ type: query.type })
  if (query.category) {
    const ids = await categoryWithDescendants(query.category, storefront)
    if (ids.length === 0) return null
    and.push({ categoryIds: { $in: ids } })
  }
  if (query.sizes?.length) {
    and.push({ variants: { $elemMatch: { size: { $in: query.sizes }, ...(storefront ? { isAvailable: true } : {}) } } })
  }
  if (query.teams?.length) and.push({ team: { $in: exactInsensitive(query.teams) } })
  if (query.brands?.length) and.push({ brand: { $in: exactInsensitive(query.brands) } })
  if (query.colors?.length) and.push({ 'attributes.colorFamily': { $in: query.colors.map((c) => c.toLowerCase()) } })
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    and.push({ price: { ...(query.minPrice !== undefined ? { $gte: query.minPrice } : {}), ...(query.maxPrice !== undefined ? { $lte: query.maxPrice } : {}) } })
  }
  if (query.featured !== undefined) and.push({ isFeatured: query.featured })
  if (query.gender) {
    // Jerseys saved before size types existed count as men's (as on the product page).
    const jerseySizeTypes: (ProductGender | null)[] = query.gender === 'men' ? ['men', null] : [query.gender]
    and.push({ $or: [{ type: 'jersey', sizeType: { $in: jerseySizeTypes } }, { type: 'shoe', gender: query.gender }] })
  }
  if (query.q) {
    // Substring search (partial words, both languages); the Admin also finds SKUs and slugs.
    const rx = new RegExp(escapeRegex(query.q), 'i')
    const fields = ['name.en', 'name.ar', 'team', 'brand', ...(storefront ? [] : ['sku', 'slug', 'variants.sku'])]
    and.push({ $or: fields.map((f) => ({ [f]: rx })) })
  }
  return and.length ? { $and: and } : {}
}

/* ───────────── Storefront lookups (categories and badges, cached) ───────────── */

const LOOKUP_TTL_MS = 60_000
type LookupCategory = Lean<CategoryDoc>
type LookupBadge = Lean<BadgeDoc>

/**
 * Every active category and badge, kept for a minute (and cleared on any Admin
 * change to the catalogue, see utils/cache.ts). Storefront product queries use
 * them instead of populate() and category look-ups — one database round trip
 * per listing instead of two to four.
 */
function activeCategories(): Promise<Map<string, LookupCategory>> {
  return cached('lookup:active-categories', LOOKUP_TTL_MS, async () => {
    const docs = await Category.find({ isActive: true }).select('slug name type parentId').lean<LookupCategory[]>()
    return new Map(docs.map((c) => [String(c._id), c]))
  })
}

function activeBadges(): Promise<Map<string, LookupBadge>> {
  return cached('lookup:active-badges', LOOKUP_TTL_MS, async () => {
    const docs = await Badge.find({ isActive: true }).select('type name image price style').lean<LookupBadge[]>()
    return new Map(docs.map((b) => [String(b._id), b]))
  })
}

/** Same result as categoryWithDescendants(…, true), from the cached active categories. */
async function activeCategoryWithDescendants(idOrSlug: string): Promise<Types.ObjectId[]> {
  const all = [...(await activeCategories()).values()]
  const byId = Types.ObjectId.isValid(idOrSlug) && /^[a-f\d]{24}$/i.test(idOrSlug)
  const root = all.find((c) => (byId ? String(c._id) === idOrSlug.toLowerCase() : c.slug === idOrSlug))
  if (!root) return []
  const ids = [root._id]
  for (let i = 0; i < ids.length; i++) {
    const parent = String(ids[i])
    for (const c of all) {
      if (c.type === root.type && c.parentId && String(c.parentId) === parent && !ids.some((id) => id.equals(c._id))) ids.push(c._id)
    }
  }
  return ids
}

/** Like populate() with the active-only matches: references kept in their order, inactive / missing ones left out. */
async function withActiveReferences<T extends { badgeIds?: Types.ObjectId[]; categoryIds?: Types.ObjectId[] }>(
  products: T[]
): Promise<(Omit<T, 'badgeIds' | 'categoryIds'> & { badgeIds: LookupBadge[]; categoryIds: LookupCategory[] })[]> {
  const [categories, badges] = await Promise.all([activeCategories(), activeBadges()])
  const pick = <V>(ids: Types.ObjectId[] | undefined, from: Map<string, V>) => (ids ?? []).flatMap((id) => from.get(String(id)) ?? [])
  return products.map((p) => ({ ...p, badgeIds: pick(p.badgeIds, badges), categoryIds: pick(p.categoryIds, categories) }))
}

function pagination(page: number, limit: number, total: number): PaginatedResponse<never>['pagination'] {
  return { page, limit, total, totalPages: Math.ceil(total / limit) }
}

export async function listStorefrontProducts(query: ProductListQuery): Promise<PaginatedResponse<ProductCardResponse | ProductDetailResponse>> {
  const filter = await buildFilter(query, true)
  if (!filter) return { data: [], pagination: pagination(query.page, query.limit, 0) }
  if (query.view === 'full') {
    const [items, total] = await Promise.all([
      Product.find(filter)
        .sort(SORTS[query.sort])
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean<Lean<ProductDoc>[]>(),
      Product.countDocuments(filter),
    ])
    return { data: (await withActiveReferences(items)).map(toDetail), pagination: pagination(query.page, query.limit, total) }
  }
  const [items, total] = await Promise.all([
    Product.find(filter)
      .sort(SORTS[query.sort])
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .select('-description -features -attributes -customization')
      .lean<Lean<ProductDoc>[]>(),
    Product.countDocuments(filter),
  ])
  return { data: (await withActiveReferences(items)).map(toCard), pagination: pagination(query.page, query.limit, total) }
}

/* ───────────── Filter options (facets) ───────────── */

export interface FacetOption {
  value: string
  count: number
}

export interface ProductFacets {
  type: ProductType
  /** Products of this type a customer can see. */
  total: number
  /** Each filter section's options with the number of matching products. */
  options: Record<'team' | 'brand' | 'season' | 'type' | 'size' | 'color', FacetOption[]>
  /** Lowest and highest price (QAR), or null when there are no products. */
  price: { min: number; max: number } | null
}

/**
 * The storefront filter drawer's fixed options (season, shoe type, sizes, colours —
 * the same lists as the storefront's filterConfig.ts). Teams and brands come
 * from the products themselves.
 */
const FACET_CANDIDATES: Record<ProductType, { season: string[]; type: string[]; size: string[]; color: string[] }> = {
  jersey: {
    season: ['24/25', 'retro'],
    type: [],
    size: ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
    color: ['white', 'navy', 'red', 'pink', 'yellow', 'blue', 'black', 'gray'],
  },
  shoe: {
    season: [],
    type: ['casual', 'formal', 'sneakers', 'loafers'],
    size: ['39', '40', '41', '42', '43', '44', '45'],
    color: ['black', 'white', 'brown', 'tan', 'grey', 'blue', 'beige', 'red'],
  },
  // Clothes: no seasons or style types; colours come from the products' own colour family (see below).
  clothes: {
    season: [],
    type: [],
    size: [...CLOTHES_SIZES],
    color: [],
  },
}

type FacetProduct = Pick<Lean<ProductDoc>, '_id' | 'sku' | 'team' | 'brand' | 'price' | 'categoryIds'> & {
  name: { en: string }
  description?: { en?: string }
  attributes?: { color?: string; colorFamily?: string }
  variants: { size: string; isAvailable: boolean }[]
}

/**
 * GET /api/products/filters?type= — the filter drawer's options and counts for
 * one product type, computed here instead of downloading every product to the
 * browser. Counts follow the drawer's matching rules (filterConfig.ts): a team /
 * brand / colour / shoe type matches when the product's field — or its name —
 * contains the option; seasons match the name, description or SKU ("retro":
 * a "Retro" main category or a year "19…"); sizes count available sizes only.
 */
export async function storefrontFilterOptions(type: ProductType): Promise<ProductFacets> {
  const [products, categories] = await Promise.all([
    Product.find({ status: 'active', 'variants.isAvailable': true, type })
      .select('name.en description.en sku team brand price categoryIds attributes.color attributes.colorFamily variants.size variants.isAvailable')
      .lean<FacetProduct[]>(),
    activeCategories(),
  ])
  const categoryNames = new Map([...categories.values()].filter((c) => c.type === type).map((c) => [String(c._id), c.name.en.toLowerCase()]))
  const candidates = FACET_CANDIDATES[type]

  const rows = products.map((p) => {
    const cats = (p.categoryIds ?? []).map((id) => categoryNames.get(String(id))).filter((n): n is string => n !== undefined)
    const name = p.name.en.toLowerCase()
    return {
      name,
      team: (type === 'jersey' ? p.team || p.brand || '' : '').toLowerCase(),
      brand: (type === 'shoe' || type === 'clothes' ? p.brand || p.team || '' : '').toLowerCase(),
      text: `${p.name.en} ${p.description?.en ?? ''} ${p.sku}`.toLowerCase(),
      primaryCategory: cats[0] ?? '',
      categories: cats,
      color: (p.attributes?.color ?? '').toLowerCase(),
      colorFamily: (p.attributes?.colorFamily ?? '').toLowerCase(),
      sizes: new Set(p.variants.filter((v) => v.isAvailable).map((v) => v.size.toUpperCase())),
      price: p.price,
    }
  })
  type Row = (typeof rows)[number]
  const count = (values: readonly string[], matches: (row: Row, value: string) => boolean): FacetOption[] =>
    values.map((value) => ({ value, count: rows.filter((r) => matches(r, value.toLowerCase())).length }))
  const distinct = (pick: (p: FacetProduct) => string | undefined) =>
    [...new Set(products.map(pick).map((v) => v?.trim()).filter((v): v is string => Boolean(v)))].sort((a, b) => a.localeCompare(b))

  const prices = rows.map((r) => r.price)
  return {
    type,
    total: rows.length,
    options: {
      team: type === 'jersey' ? count(distinct((p) => p.team || p.brand), (r, v) => r.team.includes(v) || r.name.includes(v)) : [],
      brand: type === 'shoe' || type === 'clothes' ? count(distinct((p) => p.brand || p.team), (r, v) => r.brand.includes(v) || r.name.includes(v)) : [],
      season: count(candidates.season, (r, v) => (v === 'retro' ? r.primaryCategory.includes('retro') || r.text.includes('19') : r.text.includes(v))),
      type: count(candidates.type, (r, v) => r.categories.some((c) => c.includes(v)) || r.name.includes(v)),
      size: count(candidates.size, (r, v) => r.sizes.has(v.toUpperCase())),
      color: count(type === 'clothes' ? distinct((p) => p.attributes?.colorFamily?.toLowerCase()) : candidates.color, (r, v) => r.color.includes(v) || r.colorFamily.includes(v)),
    },
    price: prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : null,
  }
}

export async function listAdminProducts(query: AdminProductListQuery): Promise<PaginatedResponse<ProductResponse>> {
  const filter = await buildFilter(query, false)
  if (!filter) return { data: [], pagination: pagination(query.page, query.limit, 0) }
  const [items, total] = await Promise.all([
    Product.find(filter)
      .sort(SORTS[query.sort])
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean<Lean<ProductDoc>[]>(),
    Product.countDocuments(filter),
  ])
  return {
    data: items.map((p) => withId<ProductResponse>(Object.assign({ ...p }, { customization: normalizeCustomization(p.customization) }))),
    pagination: pagination(query.page, query.limit, total),
  }
}

export type ProductLookup = { id: string } | { slug: string }

function lookupFilter(lookup: ProductLookup): QueryFilter<ProductDoc> | null {
  if ('id' in lookup) return /^[a-f\d]{24}$/i.test(lookup.id) ? { _id: new Types.ObjectId(lookup.id) } : null
  return { slug: lookup.slug.toLowerCase() }
}

/** Product page: active and available products only, with active categories and badges. */
export async function getStorefrontProduct(lookup: ProductLookup): Promise<ProductDetailResponse> {
  const filter = lookupFilter(lookup)
  if (!filter) throw productNotFound()
  const product = await Product.findOne({ ...filter, status: 'active', 'variants.isAvailable': true }).lean<Lean<ProductDoc>>()
  if (!product) throw productNotFound()
  const [populated] = await withActiveReferences([product])
  return toDetail(populated as PopulatedProduct)
}

async function loadProduct(id: string): Promise<ProductDocument> {
  const filter = lookupFilter({ id })
  const product = filter ? await Product.findOne(filter) : null
  if (!product) throw productNotFound()
  return product
}

export async function getAdminProduct(lookup: ProductLookup): Promise<ProductResponse> {
  const filter = lookupFilter(lookup)
  const product = filter ? await Product.findOne(filter) : null
  if (!product) throw productNotFound()
  return toProductResponse(product)
}

/* ───────────── Integrity checks ───────────── */

/**
 * Categories must exist and belong to the product's type; a newly assigned
 * category must also be active (one the product already has may stay even if
 * it was deactivated since). Badges must exist.
 */
async function assertReferences(
  type: ProductType,
  categoryIds: readonly (string | Types.ObjectId)[],
  badgeIds: readonly (string | Types.ObjectId)[],
  currentCategoryIds: readonly (string | Types.ObjectId)[] = []
): Promise<void> {
  const problems: { path: string; message: string }[] = []
  if (categoryIds.length) {
    const found = await Category.find({ _id: { $in: categoryIds } }).select('type isActive name').lean()
    categoryIds.forEach((id, i) => {
      const category = found.find((c) => c._id.equals(id))
      const isNew = !currentCategoryIds.some((cur) => String(cur) === String(id))
      if (!category) problems.push({ path: `categoryIds.${i}`, message: `category ${String(id)} does not exist` })
      else if (category.type !== type) problems.push({ path: `categoryIds.${i}`, message: `“${category.name.en}” is a ${category.type} category, not ${type}` })
      else if (isNew && !category.isActive) problems.push({ path: `categoryIds.${i}`, message: `“${category.name.en}” is inactive; activate it in Admin › Categories first` })
    })
  }
  if (badgeIds.length) {
    const found = await Badge.find({ _id: { $in: badgeIds } }).select('_id').lean()
    badgeIds.forEach((id, i) => {
      if (!found.some((b) => b._id.equals(id))) problems.push({ path: `badgeIds.${i}`, message: `badge ${String(id)} does not exist` })
    })
  }
  if (problems.length) throw new AppError(400, 'INVALID_REFERENCE', 'Some categories or badges are invalid.', problems)
}

/** Friendly 409s before writing (the unique indexes still decide under concurrency). */
async function assertUnique(fields: { slug?: string; sku?: string; variantSkus?: string[] }, excludeId?: Types.ObjectId): Promise<void> {
  const notSelf = excludeId ? { _id: { $ne: excludeId } } : {}
  if (fields.slug && (await Product.exists({ slug: fields.slug, ...notSelf }))) throw slugTaken()
  if (fields.sku && (await Product.exists({ sku: fields.sku, ...notSelf }))) throw skuTaken()
  const skus = fields.variantSkus ?? []
  if (new Set(skus).size !== skus.length) {
    throw new AppError(400, 'VALIDATION_ERROR', 'The data is invalid.', [{ path: 'variants', message: 'size SKUs must be different' }])
  }
  if (skus.length && (await Product.exists({ 'variants.sku': { $in: skus }, ...notSelf }))) throw variantSkuTaken()
}

const variantSkusOf = (variants: readonly { sku?: string | undefined }[] | undefined) =>
  (variants ?? []).map((v) => v.sku).filter((s): s is string => Boolean(s))

async function saveOrConflict(product: ProductDocument): Promise<ProductDocument> {
  try {
    return await product.save()
  } catch (err) {
    throw conflictFromDuplicate(err) ?? err
  }
}

/* ───────────── Create / update / delete ───────────── */

/**
 * Creates a product, optionally with images in the same request. Everything
 * that can be checked is checked BEFORE uploading (data, references,
 * uniqueness, files); if saving still fails, the uploaded images are deleted.
 */
export async function createProduct(input: CreateProductRequest, files: readonly UploadFile[], storage: ImageStorage): Promise<ProductResponse> {
  if (files.length) assertValidImages(files)
  await assertReferences(input.type, input.categoryIds, input.badgeIds)
  await assertUnique({ slug: input.slug, sku: input.sku, variantSkus: variantSkusOf(input.variants) })

  const product = new Product({ ...input, images: [] })
  try {
    await product.validate()
  } catch (err) {
    // "An active product needs an image" is satisfied by the files about to be uploaded.
    if (!(err instanceof mongoose.Error.ValidationError) || !files.length) throw err
    delete err.errors.images
    if (Object.keys(err.errors).length) throw err
  }

  const images = files.length ? await uploadAll(storage, files, IMAGE_FOLDER) : []
  product.images = images as typeof product.images
  try {
    return toProductResponse(await saveOrConflict(product))
  } catch (err) {
    await destroyQuietly(storage, publicIdsOf(images))
    throw err
  }
}

const publicIdsOf = (images: readonly ImageAsset[]) => images.map((i) => i.publicId).filter((id): id is string => Boolean(id))

export async function updateProduct(id: string, input: UpdateProductRequest): Promise<ProductResponse> {
  const product = await loadProduct(id)
  const previousCategoryIds = [...product.categoryIds]
  const { customization, ...fields } = input

  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    // null clears an optional field (description, brand, team, "was" price).
    product.set(key, value === null ? undefined : value)
  }
  if (customization) {
    for (const [option, value] of Object.entries(customization)) if (value) product.set(`customization.${option}`, value)
  }

  if (input.type !== undefined || input.categoryIds !== undefined || input.badgeIds !== undefined) {
    await assertReferences(product.type, input.categoryIds ?? product.categoryIds, input.badgeIds ?? [], previousCategoryIds)
  }
  await assertUnique(
    { ...(input.slug ? { slug: input.slug } : {}), ...(input.sku ? { sku: input.sku } : {}), variantSkus: variantSkusOf(product.variants) },
    product._id
  )
  return toProductResponse(await saveOrConflict(product))
}

/**
 * Deletes the product and removes it from every wishlist in one transaction.
 * Orders keep their own snapshot of the product, so they are unaffected.
 * Images are deleted from Cloudinary only after the database change succeeded.
 */
export async function deleteProduct(id: string, storage: ImageStorage): Promise<void> {
  const product = await loadProduct(id)
  const publicIds = publicIdsOf(product.images)
  await runInTransaction(async (session) => {
    const deleted = await Product.deleteOne({ _id: product._id }, sessionOption(session))
    if (deleted.deletedCount !== 1) throw productNotFound()
    await Wishlist.updateMany({ 'items.productId': product._id }, { $pull: { items: { productId: product._id } } }, sessionOption(session))
  })
  await destroyQuietly(storage, publicIds)
}

/** Publish (active), unpublish (draft), block / unblock. Activating re-checks images and available sizes. */
export async function setProductStatus(id: string, status: ProductStatus): Promise<ProductResponse> {
  const product = await loadProduct(id)
  product.status = status
  return toProductResponse(await product.save())
}

/** Switches one size on or off (no quantities: stock is unlimited). */
export async function setVariantAvailability(id: string, size: string, isAvailable: boolean): Promise<ProductResponse> {
  const product = await loadProduct(id)
  const variant = product.variants.find((v) => v.size === size)
  if (!variant) throw new AppError(404, 'VARIANT_NOT_FOUND', `The product has no size "${size}".`)
  variant.isAvailable = isAvailable
  return toProductResponse(await product.save())
}

/* ───────────── Images ───────────── */

export async function addProductImages(id: string, files: readonly UploadFile[], storage: ImageStorage): Promise<ProductResponse> {
  if (!files.length) throw AppError.badRequest('Attach at least one image in the "images" field.')
  assertValidImages(files)
  const product = await loadProduct(id)
  const room = LIMITS.imagesPerProduct - product.images.length
  if (files.length > room) {
    throw new AppError(400, 'TOO_MANY_IMAGES', `A product can have at most ${LIMITS.imagesPerProduct} images (${room} more allowed).`)
  }

  const uploaded = await uploadAll(storage, files, IMAGE_FOLDER)
  try {
    // Atomic append, only if there is still room (another request may have added images meanwhile).
    const result = await Product.updateOne(
      { _id: product._id, [`images.${LIMITS.imagesPerProduct - files.length}`]: { $exists: false } },
      { $push: { images: { $each: uploaded } } },
      { runValidators: true }
    )
    if (result.matchedCount !== 1) {
      throw (await Product.exists({ _id: product._id }))
        ? new AppError(409, 'TOO_MANY_IMAGES', `A product can have at most ${LIMITS.imagesPerProduct} images.`)
        : productNotFound()
    }
  } catch (err) {
    await destroyQuietly(storage, publicIdsOf(uploaded))
    throw err
  }
  return getAdminProduct({ id })
}

/**
 * Replaces one image: the new file is uploaded first, the product then points
 * to it, and only then is the old file deleted from Cloudinary. If the upload
 * or the database update fails, the old image stays untouched.
 */
export async function replaceProductImage(id: string, publicId: string, file: UploadFile | undefined, storage: ImageStorage): Promise<ProductResponse> {
  if (!file) throw AppError.badRequest('Attach the new image in the "image" field.')
  assertValidImages([file])
  const product = await loadProduct(id)
  if (!product.images.some((i) => i.publicId === publicId)) throw imageNotFound()

  const [image] = await uploadAll(storage, [file], IMAGE_FOLDER)
  if (!image) throw new AppError(502, 'IMAGE_UPLOAD_FAILED', 'The image could not be uploaded. Please try again.')
  try {
    const set: Record<string, unknown> = { 'images.$.url': image.url, 'images.$.publicId': image.publicId }
    const unset: Record<string, 1> = {}
    for (const key of ['width', 'height'] as const) {
      if (image[key] !== undefined) set[`images.$.${key}`] = image[key]
      else unset[`images.$.${key}`] = 1
    }
    const result = await Product.updateOne(
      { _id: product._id, 'images.publicId': publicId },
      { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { runValidators: true }
    )
    if (result.matchedCount !== 1) throw imageNotFound()
  } catch (err) {
    await destroyQuietly(storage, publicIdsOf([image]))
    throw err
  }
  await destroyQuietly(storage, [publicId])
  return getAdminProduct({ id })
}

export async function removeProductImage(id: string, publicId: string, storage: ImageStorage): Promise<ProductResponse> {
  const product = await loadProduct(id)
  // An active product must keep at least one image (checked atomically).
  const result = await Product.updateOne(
    { _id: product._id, 'images.publicId': publicId, $or: [{ status: { $ne: 'active' } }, { 'images.1': { $exists: true } }] },
    { $pull: { images: { publicId } } }
  )
  if (result.matchedCount !== 1) {
    const current = await Product.findById(product._id).select('images status').lean()
    if (!current) throw productNotFound()
    if (!current.images.some((i) => i.publicId === publicId)) throw imageNotFound()
    throw new AppError(409, 'LAST_IMAGE', 'An active product needs at least one image. Add another image first, or unpublish the product.')
  }
  await destroyQuietly(storage, [publicId])
  return getAdminProduct({ id })
}

/** New order of the existing images (the first one is the main image). */
export async function reorderProductImages(id: string, publicIds: readonly string[]): Promise<ProductResponse> {
  const product = await loadProduct(id)
  const current = (product.toObject().images ?? []) as ImageAsset[]
  const sameSet = current.length === publicIds.length && publicIds.every((pid) => current.some((i) => i.publicId === pid))
  if (!sameSet) throw new AppError(400, 'IMAGE_ORDER_MISMATCH', 'List every image of the product exactly once.')
  const reordered = publicIds.map((pid) => current.find((i) => i.publicId === pid))
  const result = await Product.updateOne(
    { _id: product._id, images: { $size: publicIds.length }, 'images.publicId': { $all: [...publicIds] } },
    { $set: { images: reordered } }
  )
  if (result.matchedCount !== 1) throw new AppError(409, 'IMAGES_CHANGED', 'The images changed meanwhile. Reload and try again.')
  return getAdminProduct({ id })
}
