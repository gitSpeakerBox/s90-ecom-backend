import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { hashPassword } from '../auth/password.js'
import { revokeUserSessions } from '../auth/session.service.js'
import { loadConfig } from '../config/env.js'
import { connectDatabase, disconnectDatabase } from '../db/mongoose.js'
import { User } from '../models/user.model.js'
import { AUTH_LIMITS, type AdminRole } from '../types/enums.js'
import { logger } from '../utils/logger.js'
import { passwordSchema } from '../validation/account.schemas.js'
import { emailSchema } from '../validation/common.schemas.js'

/**
 * Creates an Admin dashboard account (the initial admin, or more staff/admins).
 * Public registration can never do this.
 *
 *   npm run admin:create                     # asks for the details (password hidden)
 *   npm run admin:create -- --role staff     # a staff account instead of an admin
 *   npm run admin:create -- --promote        # give an EXISTING account the role (password unchanged)
 *
 * Non-interactive (CI / hosting shell): pass the values in the command's
 * environment — ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_FIRST_NAME, ADMIN_LAST_NAME.
 * They are read from the real environment only (not from .env), so a password
 * never needs to be written into a file. The password is never printed.
 */

const { values: args } = parseArgs({
  options: {
    role: { type: 'string', default: 'admin' },
    promote: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

if (args.help) {
  console.log('Usage: npm run admin:create [-- --role admin|staff] [-- --promote]')
  process.exit(0)
}

const role = z.enum(['admin', 'staff']).safeParse(args.role)
if (!role.success) {
  logger.error('--role must be "admin" or "staff".')
  process.exit(1)
}

// Captured before loadConfig() merges .env into process.env, then removed from the environment.
const fromEnv = {
  email: process.env.ADMIN_EMAIL,
  password: process.env.ADMIN_PASSWORD,
  firstName: process.env.ADMIN_FIRST_NAME,
  lastName: process.env.ADMIN_LAST_NAME,
}
delete process.env.ADMIN_PASSWORD

const adminPasswordSchema = z
  .string()
  .min(AUTH_LIMITS.adminPasswordMin, `must be at least ${AUTH_LIMITS.adminPasswordMin} characters`)
  .pipe(passwordSchema)
  .pipe(z.string().regex(/[a-z]/, 'must contain a lowercase letter').regex(/[A-Z]/, 'must contain an uppercase letter'))
const nameSchema = z.string().trim().min(1, 'is required').max(80)

function firstIssue(result: z.ZodSafeParseResult<unknown>): string | undefined {
  return result.success ? undefined : (result.error.issues[0]?.message ?? 'is invalid')
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await rl.question(question)).trim()
  } finally {
    rl.close()
  }
}

/** Reads a line without echoing it (raw mode). */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    process.stdout.write(question)
    stdin.setRawMode(true)
    stdin.setEncoding('utf8')
    stdin.resume()
    let value = ''
    const finish = (error?: Error) => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stdout.write('\n')
      if (error) reject(error)
      else resolve(value)
    }
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish()
        if (ch === '\u0003') return finish(new Error('Cancelled.'))
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1)
        else if (ch >= ' ') value += ch
      }
    }
    stdin.on('data', onData)
  })
}

async function obtain(label: string, preset: string | undefined, schema: z.ZodType<string>, options: { hidden?: boolean; optional?: boolean } = {}): Promise<string | undefined> {
  if (preset !== undefined && preset.trim() !== '') {
    const result = schema.safeParse(preset)
    if (!result.success) throw new Error(`${label} ${firstIssue(result)}`)
    return result.data
  }
  if (!process.stdin.isTTY) {
    if (options.optional) return undefined
    throw new Error(`${label} is missing. Run in a terminal to be asked, or set it in the command's environment.`)
  }
  for (;;) {
    const answer = options.hidden ? await askHidden(`${label}: `) : await ask(`${label}${options.optional ? ' (optional)' : ''}: `)
    if (answer === '' && options.optional) return undefined
    const result = schema.safeParse(answer)
    if (result.success) return result.data
    console.log(`  ${label} ${firstIssue(result)}. Please try again.`)
  }
}

async function main(): Promise<void> {
  const targetRole: AdminRole = role.data!
  const email = (await obtain('Email', fromEnv.email, emailSchema))!

  const config = loadConfig()
  await connectDatabase(config.mongodbUri, { autoIndex: !config.isProduction })
  try {
    const existing = await User.findOne({ email })
    if (existing) {
      if (!args.promote) {
        throw new Error(`An account with ${email} already exists. Use --promote to give it the ${targetRole} role (its password stays unchanged).`)
      }
      if (existing.roles.includes(targetRole)) {
        logger.info(`${email} already has the ${targetRole} role. Nothing changed.`)
        return
      }
      existing.roles = [...existing.roles, targetRole]
      await existing.save()
      // Existing sessions were issued under the old roles.
      await revokeUserSessions(existing._id)
      logger.info(`Added the ${targetRole} role to ${email} (id ${existing.id as string}).`)
      return
    }
    if (args.promote) throw new Error(`No account with ${email} exists to promote.`)

    const firstName = (await obtain('First name', fromEnv.firstName, nameSchema))!
    const lastName = await obtain('Last name', fromEnv.lastName, nameSchema, { optional: true })
    let password = await obtain(`Password (min. ${AUTH_LIMITS.adminPasswordMin} characters, upper- and lowercase letters and a number)`, fromEnv.password, adminPasswordSchema, { hidden: true })
    if (fromEnv.password === undefined || fromEnv.password === '') {
      const confirmation = await askHidden('Repeat password: ')
      if (confirmation !== password) throw new Error('The passwords do not match. Nothing was created.')
    }

    const user = await User.create({
      firstName,
      ...(lastName ? { lastName } : {}),
      email,
      passwordHash: await hashPassword(password!),
      roles: [targetRole],
      status: 'active',
      providers: [{ provider: 'email' }],
    })
    password = undefined
    logger.info(`Created ${targetRole} account ${email} (id ${user.id as string}). Sign in at POST /api/admin/auth/login.`)
  } finally {
    await disconnectDatabase()
  }
}

main().catch((err: unknown) => {
  logger.error(err instanceof Error ? err.message : String(err))
  void disconnectDatabase()
    .catch(() => undefined)
    .finally(() => process.exit(1))
})
