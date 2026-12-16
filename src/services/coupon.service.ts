import type { Types } from 'mongoose'
import { Category } from '../models/category.model.js'
import { Coupon, type CouponDocument } from '../models/coupon.model.js'
import type { ImageAsset } from '../types/common.js'
import type { CategoryDoc, CouponDoc } from '../types/documents.js'
import type { ActiveCouponQuery, AdminCouponListQuery, CreateCouponRequest, UpdateCouponRequest } from '../types/dto/requests.js'
import type { CategorySummary, CouponResponse } from '../types/dto/responses.js'
import { PRODUCT_TYPE_LABELS, PRODUCT_TYPES, type ProductType } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { sizedImageUrl } from '../utils/imageUrl.js'
import { roundMoney } from '../utils/money.js'
import { assertValidImages, destroyQuietly, uploadAll, type ImageStorage, type UploadFile } from './imageStorage.js'

/**
 * Coupons (Admin › Coupons) and the storefront coupon announcement bar.
 *
 * A promotion coupon has an English + Arabic name, product types (jerseys,
 * shoes or both), an optional category (only with a single type; none = the
 * whole type), a percentage or fixed (QAR) value with a minimum eligible order
 * amount, and an optional checkout code. Active promotions are announced in
 * the green bar above the navigation and offered at checkout. Images are no
 * longer uploaded; an image saved earlier is kept on the record (and deleted
 * from Cloudinary with the coupon). Coupons that are only discount codes
 * (created before Admin › Coupons) are listed in the Admin but not announced,
 * and no limit or usage count is ever sent to customers.
 */

const IMAGE_FOLDER = 'coupons'

export type LeanCoupon = CouponDoc & { _id: Types.ObjectId }
type LeanCategory = CategoryDoc & { _id: Types.ObjectId }
type CategoryInfo = CategorySummary & { isActive: boolean }

export type AdminCoupon = CouponResponse & { category: CategoryInfo | null }

/** What customers receive: the promotion only. */
export interface StorefrontCoupon {
  id: string
  name: { en: string; ar: string }
  productTypes: ProductType[]
  category: { id: string; slug: string; name: { en: string; ar: string } } | null
  discountType: CouponDoc['discountType']
  value: number
  /** Minimum eligible order amount (QAR); null = any order. */
  minSubtotal: number | null
  /** Checkout code, shown in the announcement bar; null = choose it at checkout. */
  code: string | null
  /** Image saved with an older promotion; null when none. */
  image: { url: string; width?: number; height?: number } | null
}

const couponNotFound = () => new AppError(404, 'COUPON_NOT_FOUND', 'Coupon not found.')
const publicIdOf = (image: ImageAsset | undefined) => (image?.publicId ? [image.publicId] : [])
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function categoryInfo(c: LeanCategory | undefined): CategoryInfo | null {
  return c ? { id: String(c._id), slug: c.slug, name: plain(c.name), type: c.type, isActive: c.isActive } : null
}

async function categoriesOf(coupons: LeanCoupon[]): Promise<Map<string, LeanCategory>> {
  const ids = [...new Set(coupons.map((c) => c.categoryId).filter(Boolean).map(String))]
  if (!ids.length) return new Map()
  const found = await Category.find({ _id: { $in: ids } }).select('slug name type isActive').lean<LeanCategory[]>()
  return new Map(found.map((c) => [String(c._id), c]))
}

/** Product types of a coupon, including coupons saved with the earlier single `productType`. */
export function typesOf(c: Pick<CouponDoc, 'productTypes' | 'productType'>): ProductType[] {
  if (c.productTypes?.length) return [...c.productTypes]
  return c.productType ? [c.productType] : []
}

/** Coupons of a product type (either field). */
const ofType = (type: ProductType) => ({ $or: [{ productTypes: type }, { productType: type }] })

function toAdmin(c: LeanCoupon, categories: Map<string, LeanCategory>): AdminCoupon {
  const { _id, productType: _legacy, ...rest } = c
  const types = typesOf(c)
  if (types.length) rest.productTypes = types
  const json = JSON.parse(JSON.stringify({ id: String(_id), ...rest })) as CouponResponse
  return { ...json, category: categoryInfo(c.categoryId ? categories.get(String(c.categoryId)) : undefined) }
}

// Newest first.
const ORDER = { createdAt: -1, _id: -1 } as const

/** Admin: every coupon (active and inactive, promotions and code-only coupons). */
export async function listAdminCoupons(query: AdminCouponListQuery): Promise<AdminCoupon[]> {
  const and: Record<string, unknown>[] = []
  if (query.productType) and.push(ofType(query.productType))
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q), 'i')
    and.push({ $or: [{ 'name.en': rx }, { 'name.ar': rx }, { code: rx }] })
  }
  const filter: Record<string, unknown> = { ...(query.active !== undefined ? { isActive: query.active } : {}), ...(and.length ? { $and: and } : {}) }
  const coupons = await Coupon.find(filter).sort(ORDER).lean<LeanCoupon[]>()
  const categories = await categoriesOf(coupons)
  return coupons.map((c) => toAdmin(c, categories))
}

async function loadCoupon(id: string): Promise<CouponDocument> {
  const coupon = /^[a-f\d]{24}$/i.test(id) ? await Coupon.findById(id) : null
  if (!coupon) throw couponNotFound()
  return coupon
}

async function respond(doc: CouponDocument): Promise<AdminCoupon> {
  const lean = doc.toObject() as LeanCoupon
  return toAdmin(lean, await categoriesOf([lean]))
}

export async function getAdminCoupon(id: string): Promise<AdminCoupon> {
  return respond(await loadCoupon(id))
}

/**
 * Storefront: active promotions (inside their validity window, if one is set)
 * of a product type. With `categoryId`, only the coupons for the whole type
 * and those for that category. A coupon of an inactive or deleted category is
 * hidden with it.
 */
export async function listActiveCoupons(query: ActiveCouponQuery): Promise<StorefrontCoupon[]> {
  return (await loadActivePromotions(query)).map((p) => p.view)
}

/** An active promotion: the stored coupon and what customers see of it. */
export interface ActivePromotion {
  coupon: LeanCoupon
  view: StorefrontCoupon
}

/** Active promotions (see listActiveCoupons), newest first; also used by checkout to apply them. */
export async function loadActivePromotions(query: ActiveCouponQuery = {}): Promise<ActivePromotion[]> {
  const now = new Date()
  const filter: Record<string, unknown> = {
    isActive: true,
    'name.en': { $type: 'string' },
    $and: [
      query.productType ? ofType(query.productType) : { $or: [{ productTypes: { $exists: true, $ne: [] } }, { productType: { $type: 'string' } }] },
      { $or: [{ startsAt: { $exists: false } }, { startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ endsAt: { $exists: false } }, { endsAt: null }, { endsAt: { $gt: now } }] },
      ...(query.categoryId ? [{ $or: [{ categoryId: null }, { categoryId: query.categoryId }] }] : []),
    ],
  }
  const coupons = await Coupon.find(filter).sort(ORDER).lean<LeanCoupon[]>()
  const categories = await categoriesOf(coupons)
  const result: ActivePromotion[] = []
  for (const c of coupons) {
    const types = typesOf(c)
    if (!c.name || !types.length) continue
    const category = c.categoryId ? categories.get(String(c.categoryId)) : undefined
    if (c.categoryId && (!category || !category.isActive)) continue
    result.push({
      coupon: c,
      view: {
        id: String(c._id),
        name: { en: c.name.en, ar: c.name.ar },
        productTypes: types,
        category: category ? { id: String(category._id), slug: category.slug, name: plain(category.name) } : null,
        discountType: c.discountType,
        value: c.value,
        minSubtotal: typeof c.minSubtotal === 'number' && c.minSubtotal > 0 ? c.minSubtotal : null,
        code: c.code ?? null,
        image: c.image?.url ? { url: sizedImageUrl(c.image.url, 'card'), ...(c.image.width ? { width: c.image.width } : {}), ...(c.image.height ? { height: c.image.height } : {}) } : null,
      },
    })
  }
  return result
}

/* ───────────── Coupon rules (checkout and Admin › Manual Order) ───────────── */

/** One priced order line, as coupon eligibility sees it. */
export type LineForCoupon = { productType: ProductType; categoryIds: string[]; lineTotal: number }

export interface CouponEvaluation {
  eligible: boolean
  reason: 'below_minimum' | 'no_eligible_items' | null
  /** Subtotal of the cart lines the coupon applies to (QAR, before shipping). */
  eligibleSubtotal: number
  /** Discount for this cart (QAR); 0 when not eligible. */
  discount: number
  /** Amount still needed to reach the minimum (QAR); 0 when reached. */
  shortfall: number
}

/**
 * The coupon's discount for these lines, calculated from the saved coupon only.
 * Only lines of the coupon's product types (and its category, when it has one)
 * count; their subtotal must reach the minimum; the discount applies to those
 * lines only (percentage of them, or the flat amount, never more than them).
 */
export function evaluateCoupon(
  coupon: Pick<LeanCoupon, 'productTypes' | 'productType' | 'categoryId' | 'discountType' | 'value' | 'minSubtotal' | 'maxDiscount'>,
  lines: readonly LineForCoupon[]
): CouponEvaluation {
  // A code-only coupon (no product types) applies to every product.
  const types = typesOf(coupon)
  const categoryId = coupon.categoryId ? String(coupon.categoryId) : null
  const eligibleSubtotal = roundMoney(
    lines.filter((l) => (types.length === 0 || types.includes(l.productType)) && (!categoryId || l.categoryIds.includes(categoryId))).reduce((s, l) => s + l.lineTotal, 0)
  )
  const minimum = typeof coupon.minSubtotal === 'number' && coupon.minSubtotal > 0 ? coupon.minSubtotal : 0
  const shortfall = roundMoney(Math.max(0, minimum - eligibleSubtotal))
  if (eligibleSubtotal <= 0) return { eligible: false, reason: 'no_eligible_items', eligibleSubtotal: 0, discount: 0, shortfall }
  if (shortfall > 0) return { eligible: false, reason: 'below_minimum', eligibleSubtotal, discount: 0, shortfall }
  let discount = coupon.discountType === 'percentage' ? (eligibleSubtotal * coupon.value) / 100 : coupon.value
  if (coupon.discountType === 'percentage' && coupon.maxDiscount) discount = Math.min(discount, coupon.maxDiscount)
  return { eligible: true, reason: null, eligibleSubtotal, discount: roundMoney(Math.min(discount, eligibleSubtotal)), shortfall: 0 }
}

/** Order item snapshots (with each product's category IDs) as coupon lines. */
export function couponLines(items: readonly { productType: ProductType; lineTotal: number }[], categoryIds: readonly string[][]): LineForCoupon[] {
  return items.map((item, i) => ({ productType: item.productType, categoryIds: categoryIds[i] ?? [], lineTotal: item.lineTotal }))
}

/** Every use is taken: paid uses plus uses held by unpaid orders reach the limit. */
export const fullyUsed = (c: Pick<LeanCoupon, 'usageLimit' | 'usedCount' | 'reservedCount'>) =>
  Boolean(c.usageLimit && c.usedCount + (c.reservedCount ?? 0) >= c.usageLimit)

/** Customer-facing messages (the storefront shows its own translations of each error code). */
export const COUPON_MESSAGES = {
  notFound: 'Invalid coupon code. Please check and try again.',
  unavailable: 'This coupon is no longer available.',
  belowMinimum: 'Your order does not meet the minimum amount required for this coupon.',
  noEligibleItems: 'This coupon does not apply to the products in your cart.',
  alreadyUsed: 'You have already used this coupon.',
  pendingOrder: 'This coupon is already applied to an order awaiting payment.',
  signIn: 'Sign in to use a coupon.',
} as const

const normalizeCode = (code: string) => code.trim().toUpperCase()

/**
 * The coupon with this code, if it can be used today: an active promotion with
 * this code, or an older code-only coupon (no name or image; applies to every
 * product). `missing` = no coupon has this code; `unavailable` = it is switched
 * off, outside its dates, fully used, or its category is hidden.
 */
export async function couponByCode(code: string, promotions?: ActivePromotion[]): Promise<{ ok: true; entry: ActivePromotion } | { ok: false; reason: 'missing' | 'unavailable' }> {
  const stored = await Coupon.findOne({ code: normalizeCode(code) }).lean<LeanCoupon>()
  if (!stored) return { ok: false, reason: 'missing' }
  const id = String(stored._id)
  const promotion = (promotions ?? (await loadActivePromotions())).find((p) => p.view.id === id)
  if (promotion) return fullyUsed(promotion.coupon) ? { ok: false, reason: 'unavailable' } : { ok: true, entry: promotion }
  const isPromotion = Boolean(stored.name || typesOf(stored).length || stored.image)
  const now = Date.now()
  const inWindow = (!stored.startsAt || stored.startsAt.getTime() <= now) && (!stored.endsAt || stored.endsAt.getTime() > now)
  if (isPromotion || !stored.isActive || !inWindow || fullyUsed(stored)) return { ok: false, reason: 'unavailable' }
  if (stored.categoryId) {
    const category = await Category.findById(stored.categoryId).select('isActive').lean<{ isActive: boolean }>()
    if (!category?.isActive) return { ok: false, reason: 'unavailable' }
  }
  const label = stored.code ?? id
  return {
    ok: true,
    entry: {
      coupon: stored,
      view: {
        id,
        name: { en: label, ar: label },
        productTypes: [...PRODUCT_TYPES],
        category: null,
        discountType: stored.discountType,
        value: stored.value,
        minSubtotal: typeof stored.minSubtotal === 'number' && stored.minSubtotal > 0 ? stored.minSubtotal : null,
        code: stored.code ?? null,
        image: null,
      },
    },
  }
}

/** The category must exist and be of the coupon's (single) product type. */
async function assertCategory(categoryId: unknown, productTypes: readonly ProductType[] | undefined): Promise<void> {
  if (!categoryId) return
  if (productTypes && productTypes.length !== 1) {
    throw new AppError(400, 'VALIDATION_ERROR', 'The data is invalid.', [{ path: 'categoryId', message: 'a category can only be chosen for one product type' }])
  }
  const productType = productTypes?.[0]
  const category = await Category.findById(categoryId).select('type').lean<{ type: ProductType }>()
  if (!category) {
    throw new AppError(400, 'INVALID_REFERENCE', 'The selected category does not exist.', [{ path: 'categoryId', message: 'category does not exist' }])
  }
  if (productType && category.type !== productType) {
    const label = PRODUCT_TYPE_LABELS[productType]
    throw new AppError(400, 'VALIDATION_ERROR', 'The data is invalid.', [{ path: 'categoryId', message: `choose a ${label} category` }])
  }
}

/** Creates a coupon. No image is needed; an image file, if one is still sent, is uploaded only after the data was validated. */
export async function createCoupon(input: CreateCouponRequest, file: UploadFile | undefined, storage: ImageStorage): Promise<AdminCoupon> {
  if (file) assertValidImages([file])
  await assertCategory(input.categoryId, input.productTypes)
  const { code, ...fields } = input
  const coupon = new Coupon({ ...fields, ...(code ? { code } : {}), categoryId: input.categoryId ?? null, ...(file ? { image: { url: 'https://pending.invalid/upload' } } : {}) })
  await coupon.validate()

  const [image] = file ? await uploadAll(storage, [file], IMAGE_FOLDER) : []
  if (image) coupon.set('image', image)
  try {
    await coupon.save()
  } catch (err) {
    await destroyQuietly(storage, publicIdOf(image))
    throw err
  }
  return respond(coupon)
}

/**
 * Updates a coupon (name, product type, category, value, Active…). A new image
 * is uploaded first; the old one is deleted from Cloudinary only after the
 * database change succeeded.
 */
export async function updateCoupon(id: string, input: Partial<UpdateCouponRequest>, file: UploadFile | undefined, storage: ImageStorage): Promise<AdminCoupon> {
  if (file) assertValidImages([file])
  const coupon = await loadCoupon(id)
  for (const [key, value] of Object.entries(input)) {
    // `code: null` removes the checkout code.
    if (key === 'code' && value === null) coupon.set('code', undefined)
    else if (value !== undefined) coupon.set(key, value)
  }
  const types = input.productTypes ?? typesOf(coupon)
  await assertCategory(coupon.categoryId, types)
  if (file && !coupon.image) coupon.set('image', { url: 'https://pending.invalid/upload' })
  await coupon.validate()

  const oldImage = coupon.toObject().image
  const uploaded = file ? await uploadAll(storage, [file], IMAGE_FOLDER) : []
  if (uploaded[0]) coupon.set('image', uploaded[0])
  try {
    await coupon.save()
  } catch (err) {
    await destroyQuietly(storage, uploaded.flatMap(publicIdOf))
    throw err
  }
  if (uploaded[0]) await destroyQuietly(storage, publicIdOf(oldImage))
  return respond(coupon)
}

/** Deletes a coupon and then its Cloudinary image. Orders keep the code they were placed with. */
export async function deleteCoupon(id: string, storage: ImageStorage): Promise<void> {
  const coupon = await loadCoupon(id)
  await Coupon.deleteOne({ _id: coupon._id })
  await destroyQuietly(storage, publicIdOf(coupon.toObject().image))
}
