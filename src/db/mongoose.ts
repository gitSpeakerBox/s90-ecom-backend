import mongoose from 'mongoose'
import { logger } from '../utils/logger.js'

/**
 * Reusable MongoDB (Atlas) connection.
 * One Mongoose connection per process: call `connectDatabase` once at start-up
 * and `disconnectDatabase` on shutdown. Models registered later use it automatically.
 */

export type DatabaseStatus = 'connected' | 'connecting' | 'disconnected' | 'disconnecting'

const STATES: Record<number, DatabaseStatus> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
}

/** Host part of a connection string, for logs (credentials and query removed). */
export function describeUri(uri: string): string {
  try {
    const url = new URL(uri)
    return `${url.protocol}//${url.host}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return 'mongodb (unparseable URI)'
  }
}

let listenersAttached = false

function attachListeners(): void {
  if (listenersAttached) return
  listenersAttached = true
  const conn = mongoose.connection
  conn.on('disconnected', () => logger.warn('MongoDB disconnected'))
  conn.on('reconnected', () => logger.info('MongoDB reconnected'))
  conn.on('error', (err: Error) => logger.error(`MongoDB error: ${err.message}`))
}

export interface ConnectOptions {
  /** Build indexes from schemas automatically (development only; manage indexes explicitly in production). */
  autoIndex: boolean
}

export async function connectDatabase(uri: string, options: ConnectOptions): Promise<void> {
  mongoose.set('strictQuery', true)
  await mongoose.connect(uri, {
    appName: 's90-sport-api',
    autoIndex: options.autoIndex,
    serverSelectionTimeoutMS: 10_000,
    // A request never waits forever: no free connection within 10 s, or no answer on a
    // socket within 45 s (longer than any normal query; index builds run server-side).
    waitQueueTimeoutMS: 10_000,
    socketTimeoutMS: 45_000,
    maxPoolSize: 10,
  })
  // Listeners are attached after the first successful connection, so a failed
  // start-up reports only the connection error (not a misleading "disconnected").
  attachListeners()
  logger.info(`MongoDB connected (${describeUri(uri)}, database "${mongoose.connection.name}")`)
}

export function databaseStatus(): DatabaseStatus {
  return STATES[mongoose.connection.readyState] ?? 'disconnected'
}

/** Round-trip ping to the database; resolves with the latency in ms, rejects if unreachable. */
export async function pingDatabase(timeoutMs = 2000): Promise<number> {
  const db = mongoose.connection.db
  if (!db || databaseStatus() !== 'connected') throw new Error('Database is not connected')
  const started = performance.now()
  await Promise.race([
    db.admin().ping(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Database ping timed out')), timeoutMs).unref()),
  ])
  return Math.round(performance.now() - started)
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect()
}
