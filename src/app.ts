import cookieParser from 'cookie-parser'
import cors from 'cors'
import express, { type Express } from 'express'
import helmet from 'helmet'
import morgan from 'morgan'
import type { AppConfig } from './config/env.js'
import { createCompression } from './middleware/compression.js'
import { createErrorHandler } from './middleware/errorHandler.js'
import { notFound } from './middleware/notFound.js'
import { originCheck } from './middleware/originCheck.js'
import { requestId } from './middleware/requestId.js'
import { createApiRouter } from './routes/index.js'

/** Builds the Express application (no network or database side effects; see server.ts). */
export function createApp(config: AppConfig): Express {
  const app = express()

  app.disable('x-powered-by')
  // Behind a reverse proxy / load balancer, req.ip (rate limiting) comes from X-Forwarded-For.
  app.set('trust proxy', config.trustProxy)

  // Request ID first, so every log line and error response can carry it.
  app.use(requestId)

  // Security headers (HSTS, no-sniff, frame protection, CSP for any HTML responses…).
  app.use(helmet())

  // CORS: only the configured storefront/admin origins; cookies allowed (session authentication).
  // Requests without an Origin header (curl, server-to-server, health checks) are allowed.
  const allowed = new Set(config.frontendOrigins)
  app.use(
    cors({
      origin: (origin, callback) => callback(null, !origin || allowed.has(origin)),
      credentials: true,
    })
  )

  // Brotli / gzip for JSON and text responses of 1 KB or more (routes and error handler; see middleware/compression.ts).
  app.use(createCompression())

  // JSON bodies only, with a size limit (images will be uploaded to Cloudinary, not through JSON).
  app.use(express.json({ limit: '1mb' }))
  // Session cookies (unsigned: the value is a random token checked against the database).
  app.use(cookieParser())

  // Request logging: concise in development, Apache "combined" format in production.
  morgan.token('id', (req) => (req as express.Request).id)
  app.use(
    morgan(
      config.isProduction
        ? ':id :remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent" - :response-time ms'
        : ':method :url :status :response-time ms - :res[content-length] (:id)',
      { skip: () => config.nodeEnv === 'test' }
    )
  )

  // CSRF defence: state-changing requests from browsers must come from an allowed origin.
  app.use('/api', originCheck(config.frontendOrigins), createApiRouter(config))

  app.use(notFound)
  app.use(createErrorHandler(config.isProduction))

  return app
}
