import mongoose, { type ClientSession } from 'mongoose'
import { logger } from '../utils/logger.js'

/**
 * Runs several database writes as one MongoDB transaction: all succeed or
 * none is applied (retried automatically on transient errors).
 *
 * Transactions need a replica set — MongoDB Atlas always is one. A standalone
 * local MongoDB has no transactions: in development the writes then run
 * without one (with a warning); in production that is refused.
 */

let supported: boolean | undefined
let allowStandalone = false
let warned = false

/** Called once at start-up (see server.ts). */
export function configureTransactions(options: { allowStandaloneFallback: boolean }): void {
  allowStandalone = options.allowStandaloneFallback
}

async function transactionsSupported(): Promise<boolean> {
  if (supported !== undefined) return supported
  const db = mongoose.connection.db
  if (!db) throw new Error('MongoDB is not connected')
  const hello = (await db.admin().command({ hello: 1 })) as { setName?: string; msg?: string }
  supported = Boolean(hello.setName) || hello.msg === 'isdbgrid'
  return supported
}

/**
 * True when multi-document writes run inside real transactions (replica set).
 * Callers that compensate failed writes by hand need this: with a transaction
 * MongoDB already rolled everything back, without one nothing was undone.
 */
export function usesTransactions(): Promise<boolean> {
  return transactionsSupported()
}

export async function runInTransaction<T>(work: (session: ClientSession | null) => Promise<T>): Promise<T> {
  if (await transactionsSupported()) {
    return mongoose.connection.transaction((session) => work(session))
  }
  if (!allowStandalone) {
    throw new Error('MongoDB transactions require a replica set (e.g. MongoDB Atlas); this server is a standalone instance.')
  }
  if (!warned) {
    warned = true
    logger.warn('MongoDB is a standalone server: multi-document writes run WITHOUT transactions (development only). Use Atlas or a replica set.')
  }
  return work(null)
}
