import type { Types } from 'mongoose'
import type { ImageAsset, LocalizedText, PartialLocalizedText, PhoneNumber } from './common.js'
import type {
  AuthProvider,
  BadgeStyle,
  BadgeType,
  BannerKind,
  BannerPlacement,
  BaseCurrency,
  CouponReleaseReason,
  CouponRedemptionStatus,
  CurrencyCode,
  DiscountType,
  JerseyAddOn,
  JerseySizeType,
  JerseyVersion,
  OrderOptionCode,
  OrderSource,
  PaymentLinkStatus,
  ReelMediaType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PaymentTransactionStatus,
  ProductStatus,
  ProductType,
  SessionScope,
  SettingKey,
  UserRole,
  UserStatus,
} from './enums.js'

/**
 * Database document types: the shape each MongoDB collection stores.
 * Mongoose models are declared against these (`Schema<ProductDoc>`).
 * `_id`, `createdAt` and `updatedAt` come from Mongoose (see `WithTimestamps`).
 */

export interface Timestamps {
  createdAt: Date
  updatedAt: Date
}

/* ───────────── Product ───────────── */

export interface ProductVariantDoc {
  /** Size label; valid for the product type / jersey size type (enums.sizeProblem). */
  size: string
  /** Optional variant SKU (unique across all products when set). */
  sku?: string
  /** Admin can switch a size off; stock is unlimited, so there is no quantity. */
  isAvailable: boolean
  /** Jersey sizing detail, e.g. "38-40 in". */
  chestInches?: string
  /** Shoe size conversions. */
  sizeUs?: number
  sizeUk?: number
  width?: string
}

export interface PricedOption {
  enabled: boolean
  /** Price in QAR added when the customer selects the option. */
  price: number
}

/** A jersey version without a surcharge (Stadium is sold at the product price). */
export interface ToggleOption {
  enabled: boolean
}

/**
 * Jersey options (all paid options disabled for shoes).
 * - `stadium`: the Stadium version at the product price (off for new products until enabled).
 * - `authenticVersion`: the Authentic version; `price` is added to the product price.
 * - `shorts` / `track`: optional add-ons; `price` is added when the customer selects one.
 * Products saved before `stadium` / `track` existed are read as stadium on, track off.
 */
export interface ProductCustomizationDoc {
  nameNumber: PricedOption
  stadium: ToggleOption
  authenticVersion: PricedOption
  shorts: PricedOption
  track: PricedOption
}

export interface ProductAttributesDoc {
  material?: string
  color?: string
  colorFamily?: string
  colorHex?: string
  fit?: string
  /** Shoe construction details. */
  upperMaterial?: string
  liningMaterial?: string
  soleMaterial?: string
  closureType?: string
}

export interface ProductDoc extends Timestamps {
  type: ProductType
  /** Jerseys only: men's, women's or kids' sizes (unset on products saved before = men's). */
  sizeType?: JerseySizeType | null
  /** Shoes only: men's, women's or kids' (optional; unset = shown under every gender's "All"). */
  gender?: JerseySizeType | null
  status: ProductStatus
  slug: string
  sku: string
  name: LocalizedText
  description?: PartialLocalizedText
  /** Bullet-point features. */
  features: PartialLocalizedText[]
  brand?: string
  /** Jerseys: club or national team. */
  team?: string
  categoryIds: Types.ObjectId[]
  /** Normal and sponsor badges assigned to the product. */
  badgeIds: Types.ObjectId[]
  /** Display order = array order; the first image is the main image. */
  images: ImageAsset[]
  variants: ProductVariantDoc[]
  price: number
  /** Optional "was" price; must be higher than `price`. */
  originalPrice?: number
  currency: BaseCurrency
  attributes: ProductAttributesDoc
  customization: ProductCustomizationDoc
  isFeatured: boolean
}

/* ───────────── Category (one collection for jerseys and shoes) ───────────── */

export interface CategoryDoc extends Timestamps {
  slug: string
  name: LocalizedText
  type: ProductType
  image?: ImageAsset
  isActive: boolean
  showInMenu: boolean
  menuOrder: number
  parentId?: Types.ObjectId | null
}

/* ───────────── Badge ───────────── */

export interface BadgeDoc extends Timestamps {
  type: BadgeType
  name: LocalizedText
  /** Required for sponsor badges (their logo). */
  image?: ImageAsset
  /** Price in QAR when the badge is added to a product by the customer. */
  price: number
  style: BadgeStyle
  isActive: boolean
}

/* ───────────── Banner ───────────── */

export interface BannerContentDoc {
  eyebrow?: PartialLocalizedText
  title?: PartialLocalizedText
  text?: PartialLocalizedText
  buttonLabel?: PartialLocalizedText
}

export interface BannerDoc extends Timestamps {
  kind: BannerKind
  placement: BannerPlacement
  image: ImageAsset
  content: BannerContentDoc
  /** The banner opens this category's page… */
  categoryId?: Types.ObjectId | null
  /** …or this link (internal path like "/jerseys" or an https URL). One of the two is required. */
  link?: string
  displayOrder: number
  isActive: boolean
}

/* ───────────── User ───────────── */

export interface LinkedProviderDoc {
  provider: AuthProvider
  /** Provider's user ID (e.g. Google `sub`); not used for email/phone. */
  providerUserId?: string
  linkedAt: Date
}

export interface UserDoc extends Timestamps {
  firstName: string
  lastName?: string
  /** Lower-cased; unique when present. */
  email?: string
  phone?: PhoneNumber
  /** Argon2id or bcrypt hash only — never a plaintext password. Excluded from queries by default. */
  passwordHash?: string
  roles: UserRole[]
  providers: LinkedProviderDoc[]
  status: UserStatus
  emailVerifiedAt?: Date
  phoneVerifiedAt?: Date
  lastLoginAt?: Date
  /** Consecutive wrong passwords; reset on a successful sign-in. */
  failedLoginAttempts: number
  /** Sign-in refused until this time after too many wrong passwords. */
  lockedUntil?: Date
}

/* ───────────── Session ───────────── */

/**
 * A signed-in browser. The cookie holds a random token; only its SHA-256 hash
 * is stored, so a database leak does not expose usable sessions.
 */
export interface SessionDoc extends Timestamps {
  tokenHash: string
  userId: Types.ObjectId
  scope: SessionScope
  /** Idle expiry (pushed forward while the session is used); MongoDB deletes the session after it. */
  expiresAt: Date
  /** Hard limit from sign-in; refresh never extends it. */
  absoluteExpiresAt: Date
  lastSeenAt: Date
  ip?: string
  userAgent?: string
}

/* ───────────── Address ───────────── */

export interface AddressDoc extends Timestamps {
  userId: Types.ObjectId
  label?: string
  fullName: string
  phone: PhoneNumber
  /** ISO 3166-1 alpha-2, e.g. "QA". */
  countryCode: string
  region?: string
  city: string
  street: string
  postalCode?: string
  isDefault: boolean
}

/* ───────────── Wishlist (one per user) ───────────── */

export interface WishlistItemDoc {
  productId: Types.ObjectId
  addedAt: Date
}

export interface WishlistDoc extends Timestamps {
  userId: Types.ObjectId
  items: WishlistItemDoc[]
}

/* ───────────── Cart (one per signed-in customer) ───────────── */

/** The customer's choices for a cart line (no prices: the server prices them at quote / checkout). */
export interface CartSelectionDoc {
  version?: JerseyVersion
  addOn?: JerseyAddOn
  nameNumber?: { name?: string; number?: string }
  badgeIds?: Types.ObjectId[]
}

export interface CartLineDoc {
  productSlug: string
  productId?: Types.ObjectId
  size: string
  quantity: number
  selection?: CartSelectionDoc
  /** Option notes shown under the name; part of the line's identity with the slug and size. */
  options: string[]
  /** Last price shown for one item (display only; never used for an order). */
  price: number
  name?: string
  image?: string
  brandOrTeam?: string
  addedAt: Date
}

export interface CartDoc extends Timestamps {
  userId: Types.ObjectId
  items: CartLineDoc[]
  /** Write counter: every change must start from the latest cart (concurrent requests retry). */
  rev: number
}

/* ───────────── Order (item data is a snapshot taken at purchase) ───────────── */

export interface OrderItemOptionDoc {
  code: OrderOptionCode
  label: string
  /** e.g. personalisation text "ALI 7". */
  value?: string
  price: number
}

export interface OrderItemBadgeDoc {
  badgeId: Types.ObjectId
  type: BadgeType
  name: LocalizedText
  price: number
}

export interface OrderItemDoc {
  /** Reference kept for reporting; the snapshot below stays valid if the product changes or is deleted. */
  productId: Types.ObjectId
  productType: ProductType
  sku: string
  variantSku?: string
  name: LocalizedText
  image?: string
  size: string
  quantity: number
  /** Product price at purchase (QAR). */
  unitPrice: number
  options: OrderItemOptionDoc[]
  badges: OrderItemBadgeDoc[]
  /** (unitPrice + options + badges) × quantity. */
  lineTotal: number
}

export interface OrderAddressDoc {
  fullName: string
  phone: PhoneNumber
  countryCode: string
  region?: string
  city: string
  street: string
  postalCode?: string
}

export interface OrderContactDoc {
  email: string
  phone?: PhoneNumber
}

export interface OrderStatusChangeDoc {
  status: OrderStatus
  changedAt: Date
  /** Admin/staff user who changed it (absent for system changes). */
  changedBy?: Types.ObjectId
  note?: string
}

export interface OrderDiscountDoc {
  amount: number
  couponCode?: string
  /** Coupon promotion applied at checkout (Admin › Coupons), with its name at order time. */
  couponId?: Types.ObjectId
  couponName?: LocalizedText
  /**
   * Where the order's use of its coupon stands (orders placed since coupon
   * reservations were introduced): `reserved` while unpaid, `redeemed` once paid,
   * `released` when cancelled / payment failed / the hold expired. Each change of
   * this field adjusts the coupon's `reservedCount` / `usedCount` exactly once.
   */
  couponStatus?: CouponRedemptionStatus
}

export interface OrderDoc extends Timestamps {
  orderNumber: string
  /** Absent for guest checkout. */
  userId?: Types.ObjectId | null
  contact: OrderContactDoc
  items: OrderItemDoc[]
  subtotal: number
  discount: OrderDiscountDoc
  shippingFee: number
  total: number
  currency: BaseCurrency
  /** Currency the customer was browsing in, with the rate used for display (informational). */
  displayCurrency?: string
  exchangeRate?: number
  status: OrderStatus
  statusHistory: OrderStatusChangeDoc[]
  paymentStatus: PaymentStatus
  paymentMethod: PaymentMethod
  shippingAddress: OrderAddressDoc
  source: OrderSource
  notes?: string
  /** Set when the payment method is `payment_link`: the link sent to the customer. */
  paymentLink?: OrderPaymentLinkDoc
}

export interface OrderPaymentLinkDoc {
  /** Random, unguessable reference in the link (unique). */
  token: string
  url: string
  status: PaymentLinkStatus
  createdAt: Date
  expiresAt: Date
}

/* ───────────── Payment (future-ready; no gateway integrated) ───────────── */

export interface PaymentDoc extends Timestamps {
  orderId: Types.ObjectId
  /** Payment provider name, e.g. the gateway chosen later. */
  provider: string
  /** Provider's payment / session ID. */
  providerReference?: string
  method: PaymentMethod
  amount: number
  currency: CurrencyCode
  status: PaymentTransactionStatus
  /** Provider webhook event IDs already processed (idempotency). */
  processedEventIds: string[]
  failureReason?: string
}

/* ───────────── Coupon ───────────── */

/**
 * A coupon is a discount code (`code`, applied to manual orders) and/or a
 * promotion shown on the storefront (Admin › Coupons: `name`, `productType`,
 * optional `categoryId`, `image`). Coupons created before Admin › Coupons
 * existed have a code and no promotion fields.
 */
export interface CouponDoc extends Timestamps {
  /** Upper-cased; unique when present. */
  code?: string
  /** Promotion name shown to customers (English / Arabic). */
  name?: LocalizedText
  /** Promotion: product types it applies to — jerseys, shoes or both. */
  productTypes?: ProductType[]
  /** Earlier single product type (coupons saved before `productTypes`); moved to `productTypes` on the next save. */
  productType?: ProductType
  /** Promotion: a category of its (single) product type; null = the whole product type(s). */
  categoryId?: Types.ObjectId | null
  /** Promotion banner image (Cloudinary). */
  image?: ImageAsset
  description?: string
  discountType: DiscountType
  /** Percentage (1–100) or fixed QAR amount. */
  value: number
  /** Minimum eligible order amount (QAR); null / unset = no minimum. Flat promotions need at least QAR 200. */
  minSubtotal?: number | null
  /** Cap for percentage discounts (QAR). */
  maxDiscount?: number
  startsAt?: Date
  endsAt?: Date
  usageLimit?: number
  /** Uses by paid orders. */
  usedCount: number
  /** Uses held by unpaid orders (count towards `usageLimit` until paid or released). Missing on older coupons = 0. */
  reservedCount?: number
  perCustomerLimit?: number
  isActive: boolean
}

/* ───────────── Setting (one document per key) ───────────── */

export interface SettingDoc<V = unknown> extends Timestamps {
  key: SettingKey
  value: V
  description?: string
}

/* ───────────── Coupon redemption (one coupon use per customer) ───────────── */

export interface CouponRedemptionDoc extends Timestamps {
  couponId: Types.ObjectId
  userId: Types.ObjectId
  orderId: Types.ObjectId
  orderNumber: string
  /** Discount the order received (QAR), calculated on the server from the saved coupon. */
  discountAmount: number
  status: CouponRedemptionStatus
  /** True while reserved or redeemed: a customer has at most one such record per coupon (unique index). */
  holdsCoupon: boolean
  reservedAt: Date
  redeemedAt?: Date
  releasedAt?: Date
  releaseReason?: CouponReleaseReason
  /** Where the order was placed. Admin manual orders hold their coupon until paid or cancelled (no hold timeout); missing = storefront. */
  source?: OrderSource
}

/* ───────────── Counter (atomic sequences, e.g. order numbers) ───────────── */

/* ───────────── Reel ───────────── */

/** An uploaded reel / video / photo (Cloudinary). */
export interface ReelMediaDoc {
  type: ReelMediaType
  /** HTTPS delivery URL of the file. */
  url: string
  /** Cloudinary public ID (to transform or delete the file). */
  publicId?: string
  width?: number
  height?: number
  /** Videos: length in seconds and a still frame shown before playing. */
  duration?: number
  posterUrl?: string
}

export interface ReelDoc extends Timestamps {
  /** Product category (the products' own `type`): shown on every product page of that type. */
  category: ProductType
  media: ReelMediaDoc
  isActive: boolean
}

export interface CounterDoc {
  /** Sequence name, e.g. "order". */
  _id: string
  seq: number
}
