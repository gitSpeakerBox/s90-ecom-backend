import type { Server } from 'node:http'
import { createApp } from './app.js'
import { ConfigError, loadConfig, type AppConfig } from './config/env.js'
import { connectDatabase, describeUri, disconnectDatabase } from './db/mongoose.js'
import { configureTransactions } from './db/transaction.js'
import { logger } from './utils/logger.js'

/**
 * Entry point: validate configuration → connect to MongoDB → start HTTP.
 * Fails fast (exit code 1) when the configuration is invalid or the database
 * is unreachable at start-up, and shuts down gracefully on SIGINT/SIGTERM.
 */

const SHUTDOWN_TIMEOUT_MS = 10_000

function readConfig(): AppConfig {
  try {
    return loadConfig()
  } catch (err) {
    if (err instanceof ConfigError) {
      logger.error(err.message)
      logger.error('Copy .env.example to .env and fill in the missing values (see README).')
      process.exit(1)
    }
    throw err
  }
}

async function main(): Promise<void> {
  const config = readConfig()

  try {
    await connectDatabase(config.mongodbUri, { autoIndex: !config.isProduction })
  } catch (err) {
    logger.error(
      `Could not connect to MongoDB (${describeUri(config.mongodbUri)}): ${err instanceof Error ? err.message : String(err)}`
    )
    logger.error('Check MONGODB_URI, the database user/password and the Atlas Network Access IP list.')
    process.exit(1)
  }

  // Multi-document writes use transactions; a standalone MongoDB is tolerated in development only.
  configureTransactions({ allowStandaloneFallback: !config.isProduction })

  const app = createApp(config)
  const server: Server = app.listen(config.port, () => {
    logger.info(`S90 SPORT API listening on port ${config.port} (${config.nodeEnv})`)
    // Never logs the API key or secret.
    if (config.cloudinary) logger.info(`Image uploads: Cloudinary configured (folder "${config.cloudinary.folder}")`)
    else logger.warn('Image uploads: Cloudinary NOT configured — set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in .env')
  })
  server.on('error', async (err: NodeJS.ErrnoException) => {
    logger.error(err.code === 'EADDRINUSE' ? `Port ${config.port} is already in use.` : `HTTP server error: ${err.message}`)
    await disconnectDatabase().catch(() => undefined)
    process.exit(1)
  })

  let shuttingDown = false
  const shutdown = (reason: string, exitCode = 0) => {
    if (shuttingDown) return
    shuttingDown = true
    logger.info(`Shutting down (${reason})…`)
    const force = setTimeout(() => {
      logger.error('Shutdown timed out; forcing exit.')
      process.exit(1)
    }, SHUTDOWN_TIMEOUT_MS)
    force.unref()
    server.close(async () => {
      await disconnectDatabase().catch((err: unknown) => logger.error('Error while closing MongoDB', err))
      logger.info('Shutdown complete.')
      process.exit(exitCode)
    })
    server.closeIdleConnections()
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', reason)
    shutdown('unhandledRejection', 1)
  })
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception', err.stack)
    shutdown('uncaughtException', 1)
  })
}

void main()
