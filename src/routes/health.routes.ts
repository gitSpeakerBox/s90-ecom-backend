import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Router } from 'express'
import { databaseStatus, pingDatabase } from '../db/mongoose.js'
import type { HealthResponse } from '../types/dto/responses.js'

const { version } = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as {
  version: string
}

/**
 * GET /api/health — liveness + database readiness.
 * 200 when the database answers a ping, 503 ("degraded") otherwise, so load
 * balancers and uptime monitors can act on the status code.
 */
export function createHealthRouter(environment: string): Router {
  const router = Router()

  router.get('/', async (_req, res) => {
    let latencyMs: number | null = null
    try {
      latencyMs = await pingDatabase()
    } catch {
      latencyMs = null
    }
    const healthy = latencyMs !== null
    const body: HealthResponse = {
      status: healthy ? 'ok' : 'degraded',
      service: 's90-sport-api',
      version,
      environment,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      database: { status: databaseStatus(), latencyMs },
    }
    res.status(healthy ? 200 : 503).set('Cache-Control', 'no-store').json(body)
  })

  return router
}
