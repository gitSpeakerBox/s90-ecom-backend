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
 * Secrets never live in source code — see `.env.example`.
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
    JWT_SECRET: optional(z.string().min(32, 'must be at least 32 characters')),
    CLOUDINARY_CLOUD_NAME: optional(z.string()),
    CLOUDINARY_API_KEY: optional(z.string()),
    CLOUDINARY_API_SECRET: optional(z.string()),
  })

/** Rules that span several variables. Checked on the raw values so they are reported together with field errors. */
function crossFieldIssues(raw: NodeJS.ProcessEnv): string[] {
  const set = (key: string) => Boolean(raw[key]?.trim())
  const issues: string[] = []
  if ((raw.NODE_ENV ?? '').trim() === 'production' && !set('JWT_SECRET')) issues.push('JWT_SECRET is required in production')
  const cloudinary = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']
  if (cloudinary.some(set) && !cloudinary.every(set)) {
    issues.push('CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET must be set together (or not at all)')
  }
  return issues
}

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production'
  isProduction: boolean
  port: number
  mongodbUri: string
  frontendOrigins: string[]
  jwtSecret: string | undefined
  cloudinary: { cloudName: string; apiKey: string; apiSecret: string } | null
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
    jwtSecret: env.JWT_SECRET,
    cloudinary:
      env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET
        ? { cloudName: env.CLOUDINARY_CLOUD_NAME, apiKey: env.CLOUDINARY_API_KEY, apiSecret: env.CLOUDINARY_API_SECRET }
        : null,
  }
}
