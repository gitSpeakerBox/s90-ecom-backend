import { model, Schema, type Model } from 'mongoose'
import type { CounterDoc } from '../types/documents.js'
import { ORDER_NUMBER_OFFSET, ORDER_NUMBER_PREFIX } from '../types/enums.js'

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

/** Atomically increments and returns the next value of a named sequence (1, 2, 3…). */
export async function nextSequence(name: string): Promise<number> {
  const doc = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', lean: true })
  if (!doc) throw new Error(`Counter "${name}" could not be incremented`)
  return doc.seq
}

/** Formats a sequence value as an order number: 1 → "S90-100001". */
export function formatOrderNumber(seq: number): string {
  return `${ORDER_NUMBER_PREFIX}${ORDER_NUMBER_OFFSET + seq}`
}

/** Next unique order number (uses the "order" sequence). */
export async function nextOrderNumber(): Promise<string> {
  return formatOrderNumber(await nextSequence('order'))
}
