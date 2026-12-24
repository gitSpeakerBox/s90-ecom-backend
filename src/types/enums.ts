/**
 * Enums and shared constants — the single source for allowed values.
 * Models, validation schemas and DTOs all derive their types from these
 * arrays, so a value is added in one place only. Values mirror what the
 * S90 Stores frontend already uses (sizes, order statuses, payment methods,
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

export const PRODUCT_TYPES = ['jersey', 'shoe', 'clothes'] as const
export type ProductType = (typeof PRODUCT_TYPES)[number]
/** English plural label per product type, for validation messages. */
export const PRODUCT_TYPE_LABELS: Record<ProductType, string> = { jersey: 'Jerseys', shoe: 'Shoes', clothes: 'Clothes' }

/** draft = not visible yet; active = on sale; blocked = hidden by an admin. */
export const PRODUCT_STATUSES = ['draft', 'active', 'blocked'] as const
export type ProductStatus = (typeof PRODUCT_STATUSES)[number]

/** Jersey size types (Admin › Products): one per jersey product. */
export const JERSEY_SIZE_TYPES = ['men', 'women', 'kids'] as const
export type JerseySizeType = (typeof JERSEY_SIZE_TYPES)[number]

/**
 * Who a product is for (storefront search: Jerseys / Shoes › Men, Women, Kids).
 * Jerseys take it from their size type; shoes have their own optional `gender`
 * (Admin › Products); clothes have none.
 */
export const PRODUCT_GENDERS = JERSEY_SIZE_TYPES
export type ProductGender = JerseySizeType

/** Jersey letter sizes (all size types). */
export const JERSEY_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'] as const
/** Additional numeric kids' sizes. */
export const KIDS_NUMERIC_SIZES = ['16', '18', '20', '22', '24', '26', '28'] as const
export type JerseySize = (typeof JERSEY_SIZES)[number] | (typeof KIDS_NUMERIC_SIZES)[number]
export const JERSEY_SIZES_BY_TYPE: Record<JerseySizeType, readonly string[]> = {
  men: JERSEY_SIZES,
  women: JERSEY_SIZES,
  kids: [...JERSEY_SIZES, ...KIDS_NUMERIC_SIZES],
}
/**
 * Clothes sizes: the same letter sizes as jerseys (one shared list, kept as strings).
 * The admin picks the available ones per product. Clothes saved earlier (XS–3XL) stay valid.
 */
export const CLOTHES_SIZES = JERSEY_SIZES
export type ClothesSize = (typeof CLOTHES_SIZES)[number]

/** Shoe sizes are entered by the admin: numeric, optionally with one decimal (e.g. 38, 42.5). */
export const SHOE_SIZE_PATTERN = /^\d{1,2}(\.\d)?$/

/**
 * Why a size is not valid for a product, or null when it is. Jerseys use their
 * size type's list (products saved before size types existed count as men's);
 * shoes accept any numeric size from 1 to 60; clothes use the jersey letter
 * sizes (CLOTHES_SIZES = JERSEY_SIZES). Every type is checked explicitly.
 */
export function sizeProblem(type: ProductType, sizeType: JerseySizeType | null | undefined, size: string): string | null {
  switch (type) {
    case 'jersey': {
      const allowed = JERSEY_SIZES_BY_TYPE[sizeType ?? 'men']
      return allowed.includes(size) ? null : `"${size}" is not a ${sizeType ?? 'men'}'s jersey size (${allowed.join(', ')})`
    }
    case 'shoe': {
      const n = Number(size)
      return SHOE_SIZE_PATTERN.test(size) && n >= 1 && n <= 60 ? null : `"${size}" is not a shoe size (use numbers such as 38, 42 or 42.5)`
    }
    case 'clothes':
      return (CLOTHES_SIZES as readonly string[]).includes(size) ? null : `"${size}" is not a clothes size (${CLOTHES_SIZES.join(', ')})`
    default:
      return `unknown product type "${String(type)}"`
  }
}

/** Jersey version chosen by the customer (Authentic costs extra). */
export const JERSEY_VERSIONS = ['stadium', 'authentic'] as const
export type JerseyVersion = (typeof JERSEY_VERSIONS)[number]

/** Kinds of paid add-ons an order line can carry. */
/** Optional jersey add-ons a customer can choose (one per line). */
export const JERSEY_ADD_ONS = ['shorts', 'track'] as const
export type JerseyAddOn = (typeof JERSEY_ADD_ONS)[number]

export const ORDER_OPTION_CODES =['authentic_version', 'name_number', 'shorts', 'track'] as const
export type OrderOptionCode = (typeof ORDER_OPTION_CODES)[number]

export const BADGE_TYPES = ['normal', 'sponsor'] as const
export type BadgeType = (typeof BADGE_TYPES)[number]

/** Visual style of a normal badge on product cards (frontend BadgeStyle). */
export const BADGE_STYLES = ['light', 'dark', 'sale', 'gold', 'green'] as const
export type BadgeStyle = (typeof BADGE_STYLES)[number]

/* ───────────── Content ───────────── */

export const BANNER_KINDS = ['hero', 'sub'] as const
export type BannerKind = (typeof BANNER_KINDS)[number]

/** Where a banner is shown. Hero placements are the hero sliders; sub placements the category strips/cards. */
export const HERO_PLACEMENTS = ['home-jerseys', 'home-shoes', 'home-clothes', 'jerseys-page', 'shoes-page', 'clothes-page'] as const
export const SUB_BANNER_PLACEMENTS = [
  'home-jerseys-strip',
  'home-shoes-strip',
  'home-clothes-strip',
  'jerseys-page-cards',
  'shoes-page-cards',
  'clothes-page-cards',
] as const
export const BANNER_PLACEMENTS = [...HERO_PLACEMENTS, ...SUB_BANNER_PLACEMENTS] as const
export type HeroPlacement = (typeof HERO_PLACEMENTS)[number]
export type SubBannerPlacement = (typeof SUB_BANNER_PLACEMENTS)[number]
export type BannerPlacement = (typeof BANNER_PLACEMENTS)[number]
export const PLACEMENTS_BY_KIND: Record<BannerKind, readonly BannerPlacement[]> = {
  hero: HERO_PLACEMENTS,
  sub: SUB_BANNER_PLACEMENTS,
}

/** Catalog page of each product type (destination of a Home hero banner). */
export const PRODUCT_TYPE_PATHS: Record<ProductType, '/jerseys' | '/shoes' | '/clothes'> = {
  jersey: '/jerseys',
  shoe: '/shoes',
  clothes: '/clothes',
}

/**
 * Hero banner rules per placement:
 * - Home (`home-*`): the placement stores the product type the banner
 *   represents; no category; it opens that product type's page.
 * - Product page (`*-page`): a category of the same product type is required;
 *   it opens that category's page.
 */
export const HOME_HERO_PRODUCT_TYPE = {
  'home-jerseys': 'jersey',
  'home-shoes': 'shoe',
  'home-clothes': 'clothes',
} as const satisfies Partial<Record<HeroPlacement, ProductType>>

export const PAGE_HERO_PRODUCT_TYPE = {
  'jerseys-page': 'jersey',
  'shoes-page': 'shoe',
  'clothes-page': 'clothes',
} as const satisfies Partial<Record<HeroPlacement, ProductType>>

export type HeroRule = { section: 'home' | 'page'; productType: ProductType }

/** Product type of the categories each sub banner placement may link to. */
export const SUB_PLACEMENT_PRODUCT_TYPE: Record<SubBannerPlacement, ProductType> = {
  'home-jerseys-strip': 'jersey',
  'home-shoes-strip': 'shoe',
  'home-clothes-strip': 'clothes',
  'jerseys-page-cards': 'jersey',
  'shoes-page-cards': 'shoe',
  'clothes-page-cards': 'clothes',
}

/** The hero rule of a placement; null for sub banner placements. */
export function heroRuleOf(placement: string | undefined | null): HeroRule | null {
  if (!placement) return null
  if (Object.prototype.hasOwnProperty.call(HOME_HERO_PRODUCT_TYPE, placement)) {
    return { section: 'home', productType: HOME_HERO_PRODUCT_TYPE[placement as keyof typeof HOME_HERO_PRODUCT_TYPE] }
  }
  if (Object.prototype.hasOwnProperty.call(PAGE_HERO_PRODUCT_TYPE, placement)) {
    return { section: 'page', productType: PAGE_HERO_PRODUCT_TYPE[placement as keyof typeof PAGE_HERO_PRODUCT_TYPE] }
  }
  return null
}

/* ───────────── Users ───────────── */

export const USER_ROLES = ['customer', 'staff', 'admin'] as const
export type UserRole = (typeof USER_ROLES)[number]

export const USER_STATUSES = ['active', 'blocked'] as const
export type UserStatus = (typeof USER_STATUSES)[number]

export const AUTH_PROVIDERS = ['email', 'phone', 'google', 'apple'] as const
export type AuthProvider = (typeof AUTH_PROVIDERS)[number]

/* ───────────── Authentication ───────────── */

/** Roles that may sign in to the Admin dashboard. */
export const ADMIN_ROLES = ['staff', 'admin'] as const satisfies readonly UserRole[]
export type AdminRole = (typeof ADMIN_ROLES)[number]

/** A session belongs either to the storefront or to the Admin dashboard (separate cookies, separate lifetimes). */
export const SESSION_SCOPES = ['customer', 'admin'] as const
export type SessionScope = (typeof SESSION_SCOPES)[number]

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Session lifetimes: `idleMs` since the last request, `absoluteMs` since sign-in (refresh cannot extend it). */
export const SESSION_LIFETIMES: Record<SessionScope, { idleMs: number; absoluteMs: number }> = {
  customer: { idleMs: 7 * DAY, absoluteMs: 30 * DAY },
  admin: { idleMs: 2 * HOUR, absoluteMs: 12 * HOUR },
}

export const AUTH_LIMITS = {
  /** Consecutive failed passwords before the account is temporarily locked (protects against distributed guessing). */
  maxFailedLogins: 10,
  lockoutMs: 15 * MINUTE,
  /** How often an active session's idle expiry is pushed forward (avoids a database write on every request). */
  sessionTouchIntervalMs: 5 * MINUTE,
  /** Minimum password length for staff and admin accounts (customers: 8). */
  adminPasswordMin: 12,
} as const

/**
 * Admin permissions by role. Routes check permissions, never roles sent by the
 * client. Admins have every permission; staff run the shop day to day but
 * cannot manage accounts/roles or store settings.
 */
export const ADMIN_PERMISSIONS = [
  'dashboard:read',
  'products:read',
  'products:write',
  'catalog:write',
  'orders:read',
  'orders:write',
  'customers:read',
  'coupons:write',
  'settings:write',
  'users:manage',
] as const
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number]

export const ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  admin: ADMIN_PERMISSIONS,
  staff: ['dashboard:read', 'products:read', 'products:write', 'catalog:write', 'orders:read', 'orders:write', 'customers:read', 'coupons:write'],
}

/* ───────────── Orders & payments ───────────── */

/** Fulfilment pipeline (the five storefront/Admin statuses) plus cancellation. */
export const ORDER_STATUSES = ['processing', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'cancelled'] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export const PAYMENT_STATUSES = ['pending', 'paid', 'failed', 'refunded', 'cancelled'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

/**
 * Payment methods: checkout card / Apple Pay; Admin manual orders also cash on
 * delivery and `payment_link` (a link sent to the customer to pay online).
 */
export const PAYMENT_METHODS = ['card', 'apple_pay', 'cash_on_delivery', 'payment_link'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export const ORDER_SOURCES = ['storefront', 'admin_manual'] as const
export type OrderSource = (typeof ORDER_SOURCES)[number]

/** State of an order's payment link (the order's `paymentStatus` says whether it was paid). */
export const PAYMENT_LINK_STATUSES = ['active', 'paid', 'expired', 'cancelled'] as const
export type PaymentLinkStatus = (typeof PAYMENT_LINK_STATUSES)[number]
/** How long a generated payment link stays usable. */
export const PAYMENT_LINK_TTL_DAYS = 7

/** Lifecycle of a payment attempt with a provider (Payment model; no gateway integrated yet). */
export const PAYMENT_TRANSACTION_STATUSES = ['initiated', 'pending', 'succeeded', 'failed', 'refunded', 'cancelled'] as const
export type PaymentTransactionStatus = (typeof PAYMENT_TRANSACTION_STATUSES)[number]

/**
 * Order numbers: the delivery country's ISO code + a 6-digit number from that
 * country's own counter ("order:QA", "order:AE"…), e.g. QA000201, AE000201.
 * The first order of every country is OFFSET + 1. Orders placed before
 * country numbering keep their original "S90-100001" numbers, which stay valid.
 */
export const ORDER_NUMBER_DIGITS = 6
export const ORDER_NUMBER_OFFSET = 200
export const ORDER_NUMBER_PATTERN = /^(?:[A-Z]{2}\d{6,}|S90-\d{6,})$/

/* ───────────── Reels (Admin › Reels Management, product page media row) ───────────── */

/** The uploaded file: an image or a video (detected from the file itself). */
export const REEL_MEDIA_TYPES = ['image', 'video'] as const
export type ReelMediaType = (typeof REEL_MEDIA_TYPES)[number]

export const REEL_LIMITS = {
  /** Largest accepted video upload (bytes); images use LIMITS.imageMaxBytes. */
  videoMaxBytes: 50 * 1024 * 1024,
  /** Cards on the product page (one row on desktop). */
  perProductPage: 6,
} as const

/* ───────────── Coupons & settings ───────────── */

export const DISCOUNT_TYPES = ['percentage', 'fixed'] as const
export type DiscountType = (typeof DISCOUNT_TYPES)[number]

/** Smallest minimum eligible order amount (QAR) of a flat-discount coupon promotion (also the Admin form's default). */
export const FLAT_COUPON_MIN_ORDER = 200

/**
 * A customer's use of a coupon promotion (CouponRedemption):
 * reserved = held by an order awaiting payment; redeemed = the order was paid
 * (the coupon is used up for that customer); released = the order was
 * cancelled, its payment failed, or it was not paid in time (the coupon can be used again).
 */
export const COUPON_REDEMPTION_STATUSES = ['reserved', 'redeemed', 'released'] as const
export type CouponRedemptionStatus = (typeof COUPON_REDEMPTION_STATUSES)[number]
/** How long an unpaid checkout order keeps its coupon reserved before it is released again. */
export const COUPON_HOLD_MINUTES = 60
export const COUPON_RELEASE_REASONS = ['order_cancelled', 'payment_failed', 'payment_cancelled', 'payment_timeout'] as const
export type CouponReleaseReason = (typeof COUPON_RELEASE_REASONS)[number]

/** Keys of the Setting collection (one document per key; value shapes in validation/setting.schemas.ts). */
export const SETTING_KEYS = ['shipping', 'currency', 'jersey_options', 'countries', 'international_access'] as const
export type SettingKey = (typeof SETTING_KEYS)[number]

/* ───────────── Limits ───────────── */

export const LIMITS = {
  nameMax: 160,
  descriptionMax: 5000,
  slugMax: 120,
  skuMax: 64,
  imagesPerProduct: 12,
  /** Largest accepted image upload (bytes). */
  imageMaxBytes: 5 * 1024 * 1024,
  variantsPerProduct: 30,
  orderItemsMax: 50,
  quantityMax: 99,
  wishlistMax: 200,
  priceMax: 100_000,
} as const
