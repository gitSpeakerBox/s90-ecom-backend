import type { Types } from 'mongoose'
import type { LocalizedText } from '../common.js'
import type {
  AddressDoc,
  BadgeDoc,
  BannerDoc,
  CategoryDoc,
  CouponDoc,
  OrderDoc,
  PaymentDoc,
  ProductDoc,
  UserDoc,
  WishlistDoc,
} from '../documents.js'
import type { AdminPermission, SettingKey } from '../enums.js'
import type { SettingValues } from '../../validation/setting.schemas.js'

/**
 * Response DTOs — what the API sends to the frontend.
 *
 * `Jsonify<T>` derives the JSON form of a document type: ObjectIds and Dates
 * become strings (exactly what `res.json()` produces), so response types stay
 * in sync with the database types automatically.
 */
export type Jsonify<T> = T extends Types.ObjectId
  ? string
  : T extends Date
    ? string
    : T extends (infer U)[]
      ? Jsonify<U>[]
      : T extends object
        ? { [K in keyof T]: Jsonify<T[K]> }
        : T

/** A stored record as returned by the API: `id` instead of `_id`. */
export type Resource<T> = Jsonify<T> & { id: string }

/* ───────────── Envelopes ───────────── */

export interface ApiErrorResponse {
  error: { code: string; message: string; details?: unknown }
  requestId: string
}

export interface PaginationMeta {
  page: number
  limit: number
  total: number
  totalPages: number
}

export interface PaginatedResponse<T> {
  data: T[]
  pagination: PaginationMeta
}

export interface DataResponse<T> {
  data: T
}

/* ───────────── Catalog ───────────── */

export type CategoryResponse = Resource<CategoryDoc>
/** Category as embedded in product responses / menus. */
export type CategorySummary = Pick<CategoryResponse, 'id' | 'slug' | 'name' | 'type'>

export type BadgeResponse = Resource<BadgeDoc>
export type BadgeSummary = Pick<BadgeResponse, 'id' | 'type' | 'name' | 'image' | 'price' | 'style'>

/** Full product (admin and product page). */
export type ProductResponse = Resource<ProductDoc>

/** Product with its categories and active badges resolved (product page). */
export type ProductDetailResponse = Omit<ProductResponse, 'categoryIds' | 'badgeIds'> & {
  categories: CategorySummary[]
  badges: BadgeSummary[]
}

/** Lightweight card for listings (no description, variants reduced to sizes). */
export interface ProductCardResponse {
  id: string
  slug: string
  type: ProductResponse['type']
  name: LocalizedText
  team?: string
  brand?: string
  price: number
  originalPrice?: number
  currency: ProductResponse['currency']
  image?: string
  /** Sizes customers can choose. */
  availableSizes: string[]
  isFeatured: boolean
  badges: BadgeSummary[]
}

/** Facet counts for the storefront filter drawer. */
export interface ProductFacetsResponse {
  sizes: { value: string; count: number }[]
  teams: { value: string; count: number }[]
  brands: { value: string; count: number }[]
  colors: { value: string; count: number }[]
  price: { min: number; max: number }
}

export type BannerResponse = Resource<BannerDoc>

/* ───────────── Accounts ───────────── */

/** Users never include the password hash. */
export type UserResponse = Resource<Omit<UserDoc, 'passwordHash'>>
/** The signed-in user as returned to the storefront. */
export type CurrentUserResponse = Pick<UserResponse, 'id' | 'firstName' | 'lastName' | 'email' | 'phone' | 'roles'>

/** Sign-in / register / me / refresh. The session itself is in an HttpOnly cookie, never in the body. */
export interface AuthSessionResponse {
  user: CurrentUserResponse
  /** Send back as the X-CSRF-Token header on POST/PUT/PATCH/DELETE requests. */
  csrfToken: string
  /** Idle expiry (moves forward while the session is used). */
  expiresAt: string
  /** Latest possible expiry; after it the user must sign in again. */
  absoluteExpiresAt: string
}

/** Admin sign-in / me / refresh: also the permissions granted by the stored roles. */
export interface AdminSessionResponse extends AuthSessionResponse {
  permissions: AdminPermission[]
}

export type AddressResponse = Resource<AddressDoc>

export type WishlistResponse = Resource<WishlistDoc>

/* ───────────── Orders & payments ───────────── */

export type OrderResponse = Resource<OrderDoc>

/** Order list row (customer history / admin table). */
export type OrderSummaryResponse = Pick<
  OrderResponse,
  'id' | 'orderNumber' | 'status' | 'paymentStatus' | 'paymentMethod' | 'total' | 'currency' | 'createdAt' | 'source'
> & { itemCount: number; customerName: string }

/** Server-priced cart (checkout quote). */
export interface QuoteResponse {
  items: (Pick<OrderResponse['items'][number], 'productId' | 'name' | 'size' | 'quantity' | 'unitPrice' | 'options' | 'badges' | 'lineTotal'>)[]
  subtotal: number
  discount: { amount: number; couponCode?: string }
  shippingFee: number
  total: number
  currency: OrderResponse['currency']
}

export type PaymentResponse = Resource<PaymentDoc>

export type CouponResponse = Resource<CouponDoc>

/* ───────────── Settings & health ───────────── */

export type SettingResponse<K extends SettingKey = SettingKey> = {
  key: K
  value: SettingValues[K]
  description?: string
  updatedAt: string
}

export interface HealthResponse {
  status: 'ok' | 'degraded'
  service: string
  version: string
  environment: string
  timestamp: string
  uptimeSeconds: number
  database: { status: 'connected' | 'connecting' | 'disconnected' | 'disconnecting'; latencyMs: number | null }
}
