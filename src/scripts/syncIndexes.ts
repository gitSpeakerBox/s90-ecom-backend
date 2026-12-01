import { loadConfig } from '../config/env.js'
import { connectDatabase, disconnectDatabase } from '../db/mongoose.js'
import { ALL_MODELS } from '../models/index.js'
import { logger } from '../utils/logger.js'

/**
 * Creates / updates the indexes declared in the schemas (and drops indexes no
 * longer declared). Run once per environment and after schema index changes:
 *   npm run db:indexes
 * Writes no documents. In development Mongoose also builds indexes on start-up.
 */
async function main(): Promise<void> {
  const config = loadConfig()
  await connectDatabase(config.mongodbUri, { autoIndex: false })
  try {
    for (const model of ALL_MODELS) {
      const dropped = await model.syncIndexes()
      const indexes = await model.listIndexes()
      logger.info(`${model.modelName}: ${indexes.length} indexes${dropped.length ? ` (dropped: ${dropped.join(', ')})` : ''}`)
    }
  } finally {
    await disconnectDatabase()
  }
}

main().catch((err: unknown) => {
  logger.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
