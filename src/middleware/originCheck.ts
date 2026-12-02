import type { RequestHandler } from 'express'
import { AppError } from '../utils/AppError.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin
  } catch {
    return undefined
  }
}

/**
 * CSRF defence in depth for cookie authentication: a state-changing request
 * coming from a browser must come from an allowed frontend origin. Browsers
 * always send Origin (or at least Referer) on cross-site POSTs; requests with
 * neither are not from a browser page (curl, Postman, server-to-server) and
 * cannot carry a victim's cookies.
 */
export function originCheck(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins)
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next()
    const origin = req.get('origin')
    const referer = req.get('referer')
    const source = origin !== undefined ? (origin === 'null' ? 'null' : originOf(origin)) : referer !== undefined ? originOf(referer) : undefined
    if (origin === undefined && referer === undefined) return next()
    if (!source || !allowed.has(source)) {
      throw new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Requests from this origin are not allowed.')
    }
    next()
  }
}
