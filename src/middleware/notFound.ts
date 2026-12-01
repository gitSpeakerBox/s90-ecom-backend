import type { NextFunction, Request, Response } from 'express'
import { AppError } from '../utils/AppError.js'

/** Unknown routes become a JSON 404 (handled by the central error handler). */
export function notFound(req: Request, _res: Response, next: NextFunction): void {
  next(AppError.notFound(`Route ${req.method} ${req.path} does not exist.`))
}
