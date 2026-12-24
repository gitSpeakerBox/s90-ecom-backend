import { model, Schema, type ClientSession, type Model } from 'mongoose'
import type { CounterDoc } from '../types/documents.js'
import { ORDER_NUMBER_DIGITS, ORDER_NUMBER_OFFSET } from '../types/enums.js'

/**
 * Counter — atomic, gap-tolerant sequences (e.g. order numbers). Incremented
 * with a single findOneAndUpdate, so concurrent checkouts never get the same
 * number. The counter document is created on first use; nothing is seeded.
 */
export const counterSchema = new Schema<CounterDoc>(
  {
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0, min: 0 },
  },
  { versionKey: false, timestamps: false, strict: 'throw' }
)

export const Counter: Model<CounterDoc> = model<CounterDoc>('Counter', counterSchema)

/**
 * Atomically increments and returns the next value of a named sequence (1, 2, 3…).
 * Inside a transaction (`session`) the increment is undone if the transaction
 * aborts, and concurrent transactions on the same counter are retried by MongoDB.
 */
export async function nextSequence(name: string, session: ClientSession | null = null): Promise<number> {
  const doc = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', lean: true, session })
  if (!doc) throw new Error(`Counter "${name}" could not be incremented`)
  return doc.seq
}

/** Formats a country's sequence value as an order number: ("QA", 1) → "QA000201". */
export function formatOrderNumber(countryCode: string, seq: number): string {
  return `${countryCode.toUpperCase()}${String(ORDER_NUMBER_OFFSET + seq).padStart(ORDER_NUMBER_DIGITS, '0')}`
}

/**
 * Next unique order number for an order delivered to `countryCode`: every
 * country has its own counter ("order:QA", "order:AE"…), so QA000201,
 * QA000202… and AE000201, AE000202… run independently. Call it inside the
 * order's transaction so a failed order does not use up a number.
 */
export async function nextOrderNumber(countryCode: string, session: ClientSession | null = null): Promise<string> {
  const code = countryCode.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(code)) throw new Error(`Invalid order country "${countryCode}"`)
  return formatOrderNumber(code, await nextSequence(`order:${code}`, session))
}
