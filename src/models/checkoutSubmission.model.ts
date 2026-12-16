import { model, Schema, type Model } from 'mongoose'

/**
 * CheckoutSubmission — duplicate-submission protection for
 * POST /api/checkout/orders (the `Idempotency-Key` request header).
 *
 * `_id` is a SHA-256 hash of the key and the customer (or "guest"), so a key
 * is never stored in clear and one customer's key cannot replay another's
 * order. `fingerprint` is a hash of the request body: the same key with a
 * different order is refused. While `pending` a repeat is answered 409; once
 * `completed` a repeat gets the stored answer (the same order number) instead
 * of placing a second order. A failed attempt deletes its record, so the
 * customer can retry with the same key.
 *
 * Indexes: only `_id`. A TTL index on `expiresAt` is PROPOSED (docs/INDEX-CHANGES.md)
 * and not declared here, so starting the server never builds it. Until it is
 * applied, expired records are ignored (and replaced) on use.
 * `autoCreate: false` — the collection appears on the first submission only.
 */
export interface CheckoutSubmissionDoc {
  _id: string
  fingerprint: string
  status: 'pending' | 'completed'
  /** The answer sent for the order (order number and amounts — no address or contact data). */
  response?: unknown
  expiresAt: Date
  createdAt?: Date
  updatedAt?: Date
}

export const checkoutSubmissionSchema = new Schema<CheckoutSubmissionDoc>(
  {
    _id: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    fingerprint: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    status: { type: String, required: true, enum: ['pending', 'completed'] },
    response: { type: Schema.Types.Mixed },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false, strict: 'throw', autoCreate: false, autoIndex: false }
)

export const CheckoutSubmission: Model<CheckoutSubmissionDoc> = model<CheckoutSubmissionDoc>('CheckoutSubmission', checkoutSubmissionSchema)
