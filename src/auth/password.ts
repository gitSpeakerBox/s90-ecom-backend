import { randomBytes } from 'node:crypto'
import argon2 from 'argon2'

/**
 * Password hashing with Argon2id (OWASP parameters: 19 MiB memory, 2 passes,
 * 1 lane). Hashes are self-describing PHC strings, so the parameters can be
 * raised later: old hashes still verify and are upgraded at the next sign-in.
 */
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, OPTIONS)
}

export async function verifyPassword(hash: string, password: string): Promise<{ ok: boolean; needsRehash: boolean }> {
  try {
    const ok = await argon2.verify(hash, password)
    return { ok, needsRehash: ok && argon2.needsRehash(hash, OPTIONS) }
  } catch {
    // Malformed / unsupported hash: never a successful sign-in.
    return { ok: false, needsRehash: false }
  }
}

let dummyHash: Promise<string> | undefined

/**
 * Spends the same time as a real check when the account does not exist, so
 * response timing does not reveal which emails are registered. The dummy hash
 * is derived from random bytes at runtime and matches no password.
 */
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword(randomBytes(32).toString('hex'))
  await argon2.verify(await dummyHash, password).catch(() => false)
}
