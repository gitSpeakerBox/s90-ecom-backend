import { randomUUID } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'

declare module 'express-serve-static-core' {
  interface Request {
    /** Unique ID of this request (also returned in the X-Request-Id header and in error responses). */
    id: string
  }
}

const VALID_INCOMING_ID = /^[A-Za-z0-9._-]{8,128}$/

/** Assigns every request an ID (reusing a well-formed incoming X-Request-Id from a proxy). */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.get('x-request-id')
  req.id = incoming && VALID_INCOMING_ID.test(incoming) ? incoming : randomUUID()
  res.setHeader('X-Request-Id', req.id)
  next()
}
