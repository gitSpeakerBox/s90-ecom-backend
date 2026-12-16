import compression from 'compression'
import type { Request, RequestHandler, Response } from 'express'

/**
 * Response compression: Brotli when the client accepts it (quality 4, fast
 * enough for dynamic JSON), otherwise gzip. Only compressible text types
 * (JSON, text, …) at least `threshold` bytes long are compressed. Small answers
 * gain nothing, and images and other already-compressed media are left alone.
 *
 * Not compressed:
 * - Authentication responses (/api/auth, /api/admin/auth). They carry the CSRF
 *   token in their body, and compressing secrets next to request-controlled
 *   data allows BREACH-style guessing. Session cookies are headers and are
 *   never compressed.
 * - Images (the API does not serve them; Cloudinary does), even if one were sent.
 * - Requests with `x-no-compression` (debugging).
 */

const AUTH_PATH = /^\/api(?:\/admin)?\/auth(?:\/|$)/
const IMAGE_TYPE = /^image\//i

function shouldCompress(req: Request, res: Response): boolean {
  if (req.headers['x-no-compression']) return false
  if (AUTH_PATH.test(req.path)) return false
  const type = res.getHeader('Content-Type')
  if (typeof type === 'string' && IMAGE_TYPE.test(type)) return false
  // Default rule: compressible MIME types only (JSON, text, …).
  return compression.filter(req, res)
}

export function createCompression(): RequestHandler {
  return compression({
    filter: shouldCompress,
    // Bytes; smaller responses are sent as they are.
    threshold: 1024,
  })
}
