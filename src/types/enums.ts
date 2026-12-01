/**
 * Enums and shared constants — the single source for allowed values.
 * Models, validation schemas and DTOs all derive their types from these
 * arrays, so a value is added in one place only. Values mirror what the
 * S90 SPORT frontend already uses (sizes, order statuses, payment methods,
 * currencies).
 */

/** Product prices are stored in the catalog base currency. */
export const BASE_CURRENCY = 'QAR' as const
export type BaseCurrency = typeof BASE_CURRENCY

/** Display currencies supported by the storefront (prices are converted from QAR). */
export const CURRENCY_CODES = ['QAR', 'SAR', 'AED', 'BHD', 'OMR', 'USD', 'EUR', 'GBP', 'INR'] as const
export type CurrencyCode = (typeof CURRENCY_CODES)[number]

export const LOCALES = ['en', 'ar'] as const
export type Locale = (typeof LOCALES)[number]

/* ───────────── Catalog ───────────── */

export const PRODUCT_TYPES = ['jersey', 'shoe'] as const
export type ProductType = (typeof PRODUCT_TYPES)[number]

/** draft = not visible yet; active = on sale; blocked = hidden by an admin. */
export const PRODUCT_STATUSES = ['draft', 'active', 'blocked'] as const
export type ProductStatus = (typeof PRODUCT_STATUSES)[number]

/** Sizes the storefront sells (Admin › Products size options). */
export const JERSEY_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'] as const
export const SHOE_SIZES = ['39', '40', '41', '42', '43', '44', '45'] as const
export type JerseySize = (typeof JERSEY_SIZES)[number]
export type ShoeSize = (typeof SHOE_SIZES)[number]
export type ProductSize = JerseySize | ShoeSize
export const SIZES_BY_TYPE: Record<ProductType, readonly string[]> = { jersey: JERSEY_SIZES, shoe: SHOE_SIZES }

/** Jersey version chosen by the customer (Authentic costs extra). */
export const JERSEY_VERSIONS = ['stadium', 'authentic'] as const
export type JerseyVersion = (typeof JERSEY_VERSIONS)[number]

/** Kinds of paid add-ons an order line can carry. */
export const ORDER_OPTION_CODES = ['authentic_version', 'name_number', 'shorts'] as const
export type OrderOptionCode = (typeof ORDER_OPTION_CODES)[number]

export const BADGE_TYPES = ['normal', 'sponsor'] as const
export type BadgeType = (typeof BADGE_TYPES)[number]

/** Visual style of a normal badge on product cards (frontend BadgeStyle). */
export const BADGE_STYLES = ['light', 'dark', 'sale', 'gold', 'green'] as const
export type BadgeStyle = (typeof BADGE_STYLES)[number]

/* ───────────── Content ───────────── */

export const BANNER_KINDS = ['hero', 'sub'] as const
export type BannerKind = (typeof BANNER_KINDS)[number]

/** Where a banner is shown. Hero placements are the four hero sliders; sub placements the category strips/cards. */
export const HERO_PLACEMENTS = ['home-jerseys', 'home-shoes', 'jerseys-page', 'shoes-page'] as const
export const SUB_BANNER_PLACEMENTS = ['home-jerseys-strip', 'home-shoes-strip', 'jerseys-page-cards', 'shoes-page-cards'] as const
export const BANNER_PLACEMENTS = [...HERO_PLACEMENTS, ...SUB_BANNER_PLACEMENTS] as const
export type HeroPlacement = (typeof HERO_PLACEMENTS)[number]
export type SubBannerPlacement = (typeof SUB_BANNER_PLACEMENTS)[number]
export type BannerPlacement = (typeof BANNER_PLACEMENTS)[number]
export const PLACEMENTS_BY_KIND: Record<BannerKind, readonly BannerPlacement[]> = {
  hero: HERO_PLACEMENTS,
  sub: SUB_BANNER_PLACEMENTS,
}

/* ───────────── Users ───────────── */

export const USER_ROLES = ['customer', 'staff', 'admin'] as const
export type UserRole = (typeof USER_ROLES)[number]

export const USER_STATUSES = ['active', 'blocked'] as const
export type UserStatus = (typeof USER_STATUSES)[number]

export const AUTH_PROVIDERS = ['email', 'phone', 'google'] as const
export type AuthProvider = (typeof AUTH_PROVIDERS)[number]

/* ───────────── Orders & payments ───────────── */

/** Fulfilment pipeline (the five storefront/Admin statuses) plus cancellation. */
export const ORDER_STATUSES = ['processing', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'cancelled'] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export const PAYMENT_STATUSES = ['pending', 'paid', 'failed', 'refunded', 'cancelled'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

/** Payment methods offered today (checkout card/Apple Pay, Admin manual orders also COD). */
export const PAYMENT_METHODS = ['card', 'apple_pay', 'cash_on_delivery'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export const ORDER_SOURCES = ['storefront', 'admin_manual'] as const
export type OrderSource = (typeof ORDER_SOURCES)[number]

/** Lifecycle of a payment attempt with a provider (Payment model; no gateway integrated yet). */
export const PAYMENT_TRANSACTION_STATUSES = ['initiated', 'pending', 'succeeded', 'failed', 'refunded', 'cancelled'] as const
export type PaymentTransactionStatus = (typeof PAYMENT_TRANSACTION_STATUSES)[number]

/** Order numbers: S90-<6+ digits>, generated from the "order" counter. */
export const ORDER_NUMBER_PREFIX = 'S90-' as const
export const ORDER_NUMBER_OFFSET = 100000
export const ORDER_NUMBER_PATTERN = /^S90-\d{6,}$/

/* ───────────── Coupons & settings ───────────── */

export const DISCOUNT_TYPES = ['percentage', 'fixed'] as const
export type DiscountType = (typeof DISCOUNT_TYPES)[number]

/** Keys of the Setting collection (one document per key; value shapes in validation/setting.schemas.ts). */
export const SETTING_KEYS = ['shipping', 'currency', 'jersey_options', 'countries'] as const
export type SettingKey = (typeof SETTING_KEYS)[number]

/* ───────────── Limits ───────────── */

export const LIMITS = {
  nameMax: 160,
  descriptionMax: 5000,
  slugMax: 120,
  skuMax: 64,
  imagesPerProduct: 12,
  variantsPerProduct: 30,
  orderItemsMax: 50,
  quantityMax: 99,
  wishlistMax: 200,
  priceMax: 100_000,
} as const
