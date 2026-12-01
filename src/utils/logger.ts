/**
 * Minimal application logger (timestamp + level + message). HTTP requests are
 * logged separately by the request-logging middleware. Never pass secrets or
 * full connection strings to it.
 */

type Level = 'info' | 'warn' | 'error'

function write(level: Level, message: string, meta?: unknown): void {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`
  const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
  if (meta === undefined) out(line)
  else out(line, meta)
}

export const logger = {
  info: (message: string, meta?: unknown) => write('info', message, meta),
  warn: (message: string, meta?: unknown) => write('warn', message, meta),
  error: (message: string, meta?: unknown) => write('error', message, meta),
}
