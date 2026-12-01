import type { NextFunction, Request, Response } from 'express'
import mongoose from 'mongoose'
import { ZodError } from 'zod'
import { AppError } from '../utils/AppError.js'
import { duplicateKeyFields, isDuplicateKeyError } from '../utils/mongoErrors.js'
import { logger } from '../utils/logger.js'

/**
 * Central error handling. Every error leaves the API in one JSON shape:
 *   { "error": { "code", "message", "details"? }, "requestId" }
 * Unexpected errors are logged with their stack; their internals are never
 * sent to the client in production.
 */

interface ErrorBody {
  code: string
  message: string
  details?: unknown
}

/** body-parser errors carry an HTTP status and a type. */
function isHttpParserError(err: unknown): err is { status: number; type: string; message: string } {
  return typeof err === 'object' && err !== null && 'type' in err && 'status' in err && typeof (err as { status: unknown }).status === 'number'
}

function toResponse(err: unknown, isProduction: boolean): { status: number; body: ErrorBody } {
  if (err instanceof AppError) {
    return { status: err.status, body: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } }
  }
  if (err instanceof ZodError) {
    return {
      status: 400,
      body: {
        code: 'VALIDATION_ERROR',
        message: 'The request data is invalid.',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    }
  }
  if (isHttpParserError(err)) {
    if (err.type === 'entity.parse.failed') return { status: 400, body: { code: 'INVALID_JSON', message: 'The request body is not valid JSON.' } }
    if (err.type === 'entity.too.large') return { status: 413, body: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' } }
    if (err.status >= 400 && err.status < 500) return { status: err.status, body: { code: 'BAD_REQUEST', message: err.message } }
  }
  if (isDuplicateKeyError(err)) {
    const fields = duplicateKeyFields(err)
    return {
      status: 409,
      body: {
        code: 'DUPLICATE_KEY',
        message: fields.length ? `A record with this ${fields.join(', ')} already exists.` : 'This record already exists.',
        details: { fields },
      },
    }
  }
  if (err instanceof mongoose.Error.CastError) {
    return { status: 400, body: { code: 'INVALID_ID', message: `Invalid value for "${err.path}".` } }
  }
  if (err instanceof mongoose.Error.ValidationError) {
    return {
      status: 400,
      body: {
        code: 'VALIDATION_ERROR',
        message: 'The data is invalid.',
        details: Object.values(err.errors).map((e) => ({ path: e.path, message: e.message })),
      },
    }
  }
  const message = err instanceof Error ? err.message : String(err)
  return {
    status: 500,
    body: { code: 'INTERNAL_ERROR', message: isProduction ? 'Something went wrong. Please try again later.' : message },
  }
}

export function createErrorHandler(isProduction: boolean) {
  return function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
    if (res.headersSent) {
      next(err)
      return
    }
    const { status, body } = toResponse(err, isProduction)
    if (status >= 500) {
      logger.error(`[${req.id}] ${req.method} ${req.originalUrl} failed`, err instanceof Error ? err.stack : err)
    }
    res.status(status).json({ error: body, requestId: req.id })
  }
}
