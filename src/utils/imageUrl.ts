/**
 * Cloudinary delivery URLs sized for where an image is shown.
 *
 * The stored URL (the original upload) never changes: these helpers only build
 * the URL sent to the storefront, with `f_auto` (WebP/AVIF when the browser
 * accepts it), `q_auto` (automatic quality) and `c_limit,w_N` (scaled down to at
 * most N pixels wide, never up). Cloudinary creates each size once and serves
 * it from its CDN cache.
 *
 * Unchanged: URLs that are not Cloudinary image uploads, and URLs that already
 * carry a transformation (whatever the Admin or an earlier step chose stays).
 */

export const IMAGE_WIDTHS = {
  /** Order lines, gallery thumbnails, badges. */
  thumb: 150,
  /** Product cards, coupon cards. */
  card: 400,
  /** Product page main image. */
  detail: 1200,
  /** Full-width hero / sub banners. */
  banner: 1920,
} as const

export type ImageSize = keyof typeof IMAGE_WIDTHS

const CLOUDINARY_UPLOAD = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(.+)$/
/** A version segment ("v1712345678"): the path that follows is the public ID, untransformed. */
const VERSION_SEGMENT = /^v\d+$/
/** A transformation segment: comma-separated `x_value` parameters (e.g. "c_fill,w_400", "f_auto"). */
const TRANSFORMATION_SEGMENT = /^[a-z]{1,3}_[^/]*$/

/** The URL to deliver for `size`; any other URL is returned as it is. */
export function sizedImageUrl(url: string, size: ImageSize): string
export function sizedImageUrl(url: string | undefined, size: ImageSize): string | undefined
export function sizedImageUrl(url: string | undefined, size: ImageSize): string | undefined {
  if (!url) return url
  const match = CLOUDINARY_UPLOAD.exec(url)
  if (!match) return url
  const [, prefix, rest] = match as unknown as [string, string, string]
  const first = rest.split('/')[0] ?? ''
  if (!VERSION_SEGMENT.test(first) && TRANSFORMATION_SEGMENT.test(first)) return url
  return `${prefix}f_auto,q_auto,c_limit,w_${IMAGE_WIDTHS[size]}/${rest}`
}

/** An image object `{ url, … }` with its URL sized; the stored fields (publicId, width, height…) are kept. */
export function sizedImage<T extends { url: string }>(image: T, size: ImageSize): T
export function sizedImage<T extends { url: string }>(image: T | undefined, size: ImageSize): T | undefined
export function sizedImage<T extends { url: string }>(image: T | undefined, size: ImageSize): T | undefined {
  return image ? { ...image, url: sizedImageUrl(image.url, size) } : image
}
