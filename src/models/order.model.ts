import { model, Schema, type HydratedDocument, type Model } from 'mongoose'
import type {
  OrderAddressDoc,
  OrderContactDoc,
  OrderDiscountDoc,
  OrderDoc,
  OrderItemBadgeDoc,
  OrderItemDoc,
  OrderItemOptionDoc,
  OrderPaymentLinkDoc,
  OrderStatusChangeDoc,
} from '../types/documents.js'
import {
  BADGE_TYPES,
  BASE_CURRENCY,
  COUPON_REDEMPTION_STATUSES,
  LIMITS,
  ORDER_NUMBER_PATTERN,
  ORDER_OPTION_CODES,
  ORDER_SOURCES,
  ORDER_STATUSES,
  PAYMENT_LINK_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PRODUCT_TYPES,
} from '../types/enums.js'
import { moneyEquals, roundMoney } from '../utils/money.js'
import { toJSONPlugin } from './plugins/toJSON.js'
import { baseSchemaOptions, localizedTextSchema, moneyField, phoneSchema, toE164 } from './shared.js'
import { EMAIL_PATTERN } from './user.model.js'

/**
 * Order — every item is a SNAPSHOT of the product at purchase time (name, SKU,
 * image, size, unit price, options and badges with their prices), so later
 * catalog changes never alter past orders. Stock is unlimited: placing an
 * order reserves or deducts nothing.
 */

const optionSchema = new Schema<OrderItemOptionDoc>(
  {
    code: { type: String, required: true, enum: ORDER_OPTION_CODES },
    label: { type: String, required: true, trim: true, maxlength: 80 },
    value: { type: String, trim: true, maxlength: 40 },
    price: { ...moneyField(true) },
  },
  { _id: false }
)

const itemBadgeSchema = new Schema<OrderItemBadgeDoc>(
  {
    badgeId: { type: Schema.Types.ObjectId, ref: 'Badge', required: true },
    type: { type: String, required: true, enum: BADGE_TYPES },
    name: { type: localizedTextSchema, required: true },
    price: { ...moneyField(true) },
  },
  { _id: false }
)

const itemSchema = new Schema<OrderItemDoc>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    productType: { type: String, required: true, enum: PRODUCT_TYPES },
    sku: { type: String, required: true, trim: true, maxlength: LIMITS.skuMax },
    variantSku: { type: String, trim: true, maxlength: LIMITS.skuMax },
    name: { type: localizedTextSchema, required: true },
    image: { type: String, trim: true, maxlength: 1000 },
    size: { type: String, required: true, trim: true, maxlength: 10 },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      max: LIMITS.quantityMax,
      validate: { validator: Number.isInteger, message: 'must be a whole number' },
    },
    unitPrice: { ...moneyField(true) },
    options: { type: [optionSchema], default: [] },
    badges: { type: [itemBadgeSchema], default: [] },
    lineTotal: { ...moneyField(true) },
  },
  { _id: false }
)

const addressSnapshotSchema = new Schema<OrderAddressDoc>(
  {
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: phoneSchema, required: true },
    countryCode: { type: String, required: true, uppercase: true, match: [/^[A-Z]{2}$/, 'must be a 2-letter ISO country code'] },
    region: { type: String, trim: true, maxlength: 80 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    street: { type: String, required: true, trim: true, maxlength: 250 },
    postalCode: { type: String, trim: true, maxlength: 12 },
  },
  { _id: false }
)

const contactSchema = new Schema<OrderContactDoc>(
  {
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254, match: [EMAIL_PATTERN, 'is not a valid email address'] },
    phone: { type: phoneSchema },
  },
  { _id: false }
)

const statusChangeSchema = new Schema<OrderStatusChangeDoc>(
  {
    status: { type: String, required: true, enum: ORDER_STATUSES },
    changedAt: { type: Date, required: true, default: () => new Date() },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    note: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false }
)

const discountSchema = new Schema<OrderDiscountDoc>(
  {
    amount: { ...moneyField(true), default: 0 },
    couponCode: { type: String, trim: true, uppercase: true, maxlength: 40 },
    couponId: { type: Schema.Types.ObjectId, ref: 'Coupon' },
    couponName: { type: localizedTextSchema },
    couponStatus: { type: String, enum: COUPON_REDEMPTION_STATUSES },
  },
  { _id: false }
)

const paymentLinkSchema = new Schema<OrderPaymentLinkDoc>(
  {
    token: { type: String, required: true, match: [/^[A-Za-z0-9_-]{32,64}$/, 'must be a random URL-safe token'] },
    url: { type: String, required: true, trim: true, maxlength: 500, match: [/^https?:\/\//, 'must be an http(s) URL'] },
    status: { type: String, required: true, enum: PAYMENT_LINK_STATUSES, default: 'active' },
    createdAt: { type: Date, required: true, default: () => new Date() },
    expiresAt: { type: Date, required: true },
  },
  { _id: false }
)

export const orderSchema = new Schema<OrderDoc>(
  {
    orderNumber: { type: String, required: true, trim: true, immutable: true, match: [ORDER_NUMBER_PATTERN, 'must look like S90-100001'] },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    contact: { type: contactSchema, required: true },
    items: {
      type: [itemSchema],
      validate: {
        validator: (v: unknown[]) => v.length >= 1 && v.length <= LIMITS.orderItemsMax,
        message: `an order needs 1–${LIMITS.orderItemsMax} items`,
      },
    },
    subtotal: { ...moneyField(true) },
    discount: { type: discountSchema, default: () => ({ amount: 0 }) },
    shippingFee: { ...moneyField(true) },
    total: { ...moneyField(true) },
    // Only QAR is allowed (single-value enum). Not `immutable`: with a default and strict 'throw',
    // Mongoose 9 then rejects every save of a loaded document.
    currency: { type: String, required: true, enum: [BASE_CURRENCY], default: BASE_CURRENCY },
    // Any ISO 4217 code: admins can configure countries with new currencies (Admin › Settings).
    displayCurrency: { type: String, uppercase: true, match: /^[A-Z]{3}$/ },
    exchangeRate: { type: Number, min: 0 },
    status: { type: String, required: true, enum: ORDER_STATUSES, default: 'processing' },
    statusHistory: { type: [statusChangeSchema], default: [] },
    paymentStatus: { type: String, required: true, enum: PAYMENT_STATUSES, default: 'pending' },
    paymentMethod: { type: String, required: true, enum: PAYMENT_METHODS },
    shippingAddress: { type: addressSnapshotSchema, required: true },
    source: { type: String, required: true, enum: ORDER_SOURCES, default: 'storefront' },
    notes: { type: String, trim: true, maxlength: 1000 },
    paymentLink: { type: paymentLinkSchema },
  },
  baseSchemaOptions
)

/** Money and status consistency, checked on every save. */
orderSchema.pre('validate', function () {
  const o = this
  if (o.contact?.phone) o.contact.phone.e164 = toE164(o.contact.phone)
  if (o.shippingAddress?.phone) o.shippingAddress.phone.e164 = toE164(o.shippingAddress.phone)

  o.items.forEach((item, i) => {
    const addOns = item.options.reduce((s, x) => s + x.price, 0) + item.badges.reduce((s, x) => s + x.price, 0)
    const expected = roundMoney((item.unitPrice + addOns) * item.quantity)
    if (!moneyEquals(item.lineTotal, expected)) o.invalidate(`items.${i}.lineTotal`, `must equal (unitPrice + options + badges) × quantity = ${expected}`)
  })
  const itemsTotal = roundMoney(o.items.reduce((s, item) => s + item.lineTotal, 0))
  if (!moneyEquals(o.subtotal, itemsTotal)) o.invalidate('subtotal', `must equal the sum of line totals (${itemsTotal})`)
  const discount = o.discount?.amount ?? 0
  if (discount > o.subtotal) o.invalidate('discount.amount', 'cannot exceed the subtotal')
  const expectedTotal = roundMoney(o.subtotal - discount + o.shippingFee)
  if (!moneyEquals(o.total, expectedTotal)) o.invalidate('total', `must equal subtotal − discount + shippingFee (${expectedTotal})`)

  // The history always records the current status.
  const last = o.statusHistory.at(-1)
  if (!last) o.statusHistory.push({ status: o.status, changedAt: new Date() })
  else if (last.status !== o.status) o.invalidate('status', 'must match the latest statusHistory entry')
  // A payment link belongs to link-payment orders only, and a link can be "paid" only when the order is.
  if (o.paymentLink && o.paymentMethod !== 'payment_link') o.invalidate('paymentLink', 'only orders paid by link have a payment link')
  if (o.paymentLink?.status === 'paid' && o.paymentStatus !== 'paid') o.invalidate('paymentLink.status', 'a link is paid only when the order is paid')
  if (o.status === 'delivered' && o.paymentStatus === 'pending' && o.paymentMethod !== 'cash_on_delivery') {
    o.invalidate('paymentStatus', 'a delivered order cannot still be awaiting an online payment')
  }
})

orderSchema.index({ orderNumber: 1 }, { unique: true, name: 'order_number_unique' })
orderSchema.index({ userId: 1, createdAt: -1 }, { name: 'customer_orders', partialFilterExpression: { userId: { $type: 'objectId' } } })
orderSchema.index({ 'contact.email': 1, createdAt: -1 }, { name: 'contact_email' })
orderSchema.index({ status: 1, createdAt: -1 }, { name: 'status_newest' })
orderSchema.index({ paymentStatus: 1, createdAt: -1 }, { name: 'payment_status_newest' })
orderSchema.index({ createdAt: -1 }, { name: 'newest' })
orderSchema.index({ 'items.productId': 1 }, { name: 'product_sales' })
orderSchema.index({ 'paymentLink.token': 1 }, { unique: true, name: 'payment_link_token_unique', partialFilterExpression: { 'paymentLink.token': { $type: 'string' } } })

orderSchema.plugin(toJSONPlugin)

export type OrderDocument = HydratedDocument<OrderDoc>
export const Order: Model<OrderDoc> = model<OrderDoc>('Order', orderSchema)
