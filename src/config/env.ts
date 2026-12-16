import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { z } from 'zod'

/**
 * Centralized, validated configuration.
 *
 * Values come from the process environment. For local development a `.env`
 * file in the backend root is read as well; variables already set in the
 * environment (e.g. by the hosting platform) always take precedence.
 * Secrets never live in source code — they go in the git-ignored `.env`
 * (variable list: README → Environment variables).
 */

const ENV_FILE = fileURLToPath(new URL('../../.env', import.meta.url))

function loadEnvFile(): void {
  if (!existsSync(ENV_FILE)) return
  const parsed = parseEnv(readFileSync(ENV_FILE, 'utf8'))
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value
  }
}

/** Empty strings (e.g. `KEY=` in .env) count as "not set". */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional())

const urlList = z
  .string({ error: 'is required' })
  .trim()
  .min(1, 'is required')
  .transform((value, ctx) => {
    const origins = value.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)
    for (const origin of origins) {
      try {
        const url = new URL(origin)
        if (url.origin !== origin) throw new Error()
      } catch {
        ctx.addIssue({ code: 'custom', message: `"${origin}" is not a valid origin (e.g. https://s90sport.com)` })
      }
    }
    return origins
  })

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number({ error: 'must be a number' }).int().min(1).max(65535).default(4000),
    MONGODB_URI: z
      .string({ error: 'is required' })
      .trim()
      .regex(/^mongodb(\+srv)?:\/\/\S+$/, 'must be a mongodb:// or mongodb+srv:// connection string'),
    FRONTEND_URL: urlList,
    /** SameSite attribute of the session cookies. `none` only when the frontend runs on a different site (requires HTTPS). */
    COOKIE_SAMESITE: optional(z.enum(['strict', 'lax', 'none'], { error: 'must be strict, lax or none' })),
    /** Secure attribute of the session cookies; defaults to true in production. */
    COOKIE_SECURE: optional(z.enum(['true', 'false'], { error: 'must be true or false' })),
    /** Number of reverse proxies in front of the API (for client IPs in rate limiting); 0 when exposed directly. */
    TRUST_PROXY: optional(z.coerce.number({ error: 'must be a number' }).int().min(0).max(10)),
    CLOUDINARY_CLOUD_NAME: optional(z.string()),
    CLOUDINARY_API_KEY: optional(z.string()),
    CLOUDINARY_API_SECRET: optional(z.string()),
    /** Root folder for uploads in the Cloudinary media library. */
    CLOUDINARY_FOLDER: optional(z.string().trim().regex(/^[\w-]+(\/[\w-]+)*$/, 'must be a folder path like s90sport')),
    /** Firebase project whose ID tokens are accepted for Google / phone sign-in (public value, not a secret). Unset: those sign-ins answer 503. */
    FIREBASE_PROJECT_ID: optional(z.string().trim().regex(/^[a-z0-9-]{4,40}$/, 'must be a Firebase project ID like s90-sport')),
    /** Development only: host:port of the Firebase Auth emulator (its tokens are unsigned). Refused in production. */
    FIREBASE_AUTH_EMULATOR_HOST: optional(z.string().trim().regex(/^[\w.-]+:\d{2,5}$/, 'must look like 127.0.0.1:9099')),
  })

/** Rules that span several variables. Checked on the raw values so they are reported together with field errors. */
function crossFieldIssues(raw: NodeJS.ProcessEnv): string[] {
  const set = (key: string) => Boolean(raw[key]?.trim())
  const issues: string[] = []
  const production = (raw.NODE_ENV ?? '').trim() === 'production'
  const secure = raw.COOKIE_SECURE?.trim() ? raw.COOKIE_SECURE.trim() === 'true' : production
  if ((raw.COOKIE_SAMESITE ?? '').trim() === 'none' && !secure) issues.push('COOKIE_SAMESITE=none requires COOKIE_SECURE=true (HTTPS)')
  if (production && raw.COOKIE_SECURE?.trim() === 'false') issues.push('COOKIE_SECURE cannot be false in production')
  const cloudinary = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']
  if (cloudinary.some(set) && !cloudinary.every(set)) {
    issues.push('CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET must be set together (or not at all)')
  }
  if (production && set('FIREBASE_AUTH_EMULATOR_HOST')) issues.push('FIREBASE_AUTH_EMULATOR_HOST cannot be set in production (emulator tokens are not signed)')
  if (set('FIREBASE_AUTH_EMULATOR_HOST') && !set('FIREBASE_PROJECT_ID')) issues.push('FIREBASE_AUTH_EMULATOR_HOST requires FIREBASE_PROJECT_ID')
  return issues
}

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production'
  isProduction: boolean
  port: number
  mongodbUri: string
  frontendOrigins: string[]
  /** Number of trusted reverse proxies (Express "trust proxy"). */
  trustProxy: number
  cookies: { sameSite: 'strict' | 'lax' | 'none'; secure: boolean }
  cloudinary: { cloudName: string; apiKey: string; apiSecret: string; folder: string } | null
  /** Google / phone sign-in through Firebase; null when not configured. */
  firebase: { projectId: string; emulatorHost: string | null } | null
}

export class ConfigError extends Error {
  readonly issues: string[]

  constructor(issues: string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`)
    this.name = 'ConfigError'
    this.issues = issues
  }
}

/** Reads and validates the configuration. Throws ConfigError listing every problem. */
export function loadConfig(): AppConfig {
  loadEnvFile()
  const result = schema.safeParse(process.env)
  const issues = [
    ...(result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.') || 'env'} ${issue.message}`)),
    ...crossFieldIssues(process.env),
  ]
  if (!result.success || issues.length > 0) throw new ConfigError(issues)
  const env = result.data
  return {
    nodeEnv: env.NODE_ENV,
    isProduction: env.NODE_ENV === 'production',
    port: env.PORT,
    mongodbUri: env.MONGODB_URI,
    frontendOrigins: env.FRONTEND_URL,
    trustProxy: env.TRUST_PROXY ?? 0,
    cookies: { sameSite: env.COOKIE_SAMESITE ?? 'strict', secure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.NODE_ENV === 'production' },
    cloudinary:
      env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET
        ? { cloudName: env.CLOUDINARY_CLOUD_NAME, apiKey: env.CLOUDINARY_API_KEY, apiSecret: env.CLOUDINARY_API_SECRET, folder: env.CLOUDINARY_FOLDER ?? 's90sport' }
        : null,
    firebase: env.FIREBASE_PROJECT_ID ? { projectId: env.FIREBASE_PROJECT_ID, emulatorHost: env.FIREBASE_AUTH_EMULATOR_HOST ?? null } : null,
  }
}
