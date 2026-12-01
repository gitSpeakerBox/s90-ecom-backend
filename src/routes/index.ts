import { Router } from 'express'
import type { AppConfig } from '../config/env.js'
import { createHealthRouter } from './health.routes.js'

/**
 * All API routes, mounted under /api by the app.
 * Feature routers (auth, products, categories, orders…) will be added here.
 */
export function createApiRouter(config: AppConfig): Router {
  const router = Router()
  router.use('/health', createHealthRouter(config.nodeEnv))
  return router
}
