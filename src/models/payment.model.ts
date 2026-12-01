import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type { PaymentDoc } from '../types/documents.js'
import { CURRENCY_CODES, PAYMENT_METHODS, PAYMENT_TRANSACTION_STATUSES } from '../types/enums.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, moneyField } from './shared.js'

/**
 * Payment — one record per payment attempt with a provider (future-ready).
 * No gateway is integrated yet. When one is, an order is marked paid only from
 * a verified provider confirmation recorded here; `processedEventIds` makes
 * webhook handling idempotent.
 */
export const paymentSchema = new Schema<PaymentDoc>(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    provider: { type: String, required: true, trim: true, lowercase: true, maxlength: 40, match: [/^[a-z0-9_-]+$/, 'must be a short provider key'] },
    providerReference: { type: String, trim: true, maxlength: 255 },
    method: { type: String, required: true, enum: PAYMENT_METHODS },
    amount: { ...moneyField(true, 0.01) },
    currency: { type: String, required: true, enum: CURRENCY_CODES },
    status: { type: String, required: true, enum: PAYMENT_TRANSACTION_STATUSES, default: 'initiated' },
    processedEventIds: { type: [{ type: String, maxlength: 255 }], default: [] },
    failureReason: { type: String, trim: true, maxlength: 500 },
  },
  baseSchemaOptions
)

paymentSchema.index({ orderId: 1, createdAt: -1 }, { name: 'order_payments' })
paymentSchema.index(
  { provider: 1, providerReference: 1 },
  { unique: true, name: 'provider_reference_unique', partialFilterExpression: { providerReference: { $type: 'string' } } }
)
paymentSchema.index({ status: 1, createdAt: -1 }, { name: 'status_newest' })

paymentSchema.plugin(toJSONPlugin)

export type PaymentDocument = HydratedDocument<PaymentDoc>
export const Payment: Model<PaymentDoc> = model<PaymentDoc>('Payment', paymentSchema)
