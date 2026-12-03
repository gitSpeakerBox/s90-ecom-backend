import { Types } from 'mongoose'
import { Product } from '../models/product.model.js'
import type { ProductDoc } from '../types/documents.js'
import type { OrderLineInput, QuoteRequest } from '../types/dto/requests.js'
import type { OrderOptionCode } from '../types/enums.js'
import { normalizeCustomization } from './product.service.js'

/**
 * Server-side prices for cart lines. The browser sends only WHAT the customer
 * chose (product, size, version, add-on, name & number, quantity); every price
 * is read from the product stored in MongoDB. Prices sent by a browser are
 * never used. An order API must price its lines with `priceCartLine` too.
 */

export interface PricedLineOption {
  code: OrderOptionCode
  label: string
  value?: string
  price: number
}

export type CartLineQuote =
  | {
      ok: true
      productId: string
      size: string
      quantity: number
      version: 'stadium' | 'authentic' | null
      addOn: 'shorts' | 'track' | null
      /** Product price (QAR). */
      unitPrice: number
      options: PricedLineOption[]
      /** unitPrice + options, for one item. */
      itemPrice: number
      lineTotal: number
    }
  | { ok: false; productId: string; code: string; message: string }

const round = (n: number) => Math.round(n * 100) / 100

type Line = OrderLineInput

export function priceCartLine(product: (ProductDoc & { _id: Types.ObjectId }) | null, line: Line): CartLineQuote {
  const fail = (code: string, message: string): CartLineQuote => ({ ok: false, productId: line.productId, code, message })
  if (!product || product.status !== 'active') return fail('PRODUCT_UNAVAILABLE', 'This product is no longer available.')
  const variant = product.variants.find((v) => v.size === line.size)
  if (!variant?.isAvailable) return fail('SIZE_UNAVAILABLE', `Size ${line.size} is not available.`)

  const options: PricedLineOption[] = []
  let version: 'stadium' | 'authentic' | null = null
  let addOn: 'shorts' | 'track' | null = null
  const personalisation = [line.nameNumber?.name?.trim(), line.nameNumber?.number?.trim()].filter(Boolean).join(' ')

  if (line.badgeIds.length) return fail('OPTION_UNAVAILABLE', 'Competition badges are not offered yet.')

  if (product.type === 'shoe') {
    if (line.version || line.addOn || personalisation) return fail('OPTION_UNAVAILABLE', 'Shoes have no jersey options.')
  } else {
    const c = normalizeCustomization(product.customization)
    // Default version: Stadium when offered, else Authentic when offered, else none
    // (a jersey without version options is sold at its product price).
    version = line.version ?? (c.stadium.enabled ? 'stadium' : c.authenticVersion.enabled ? 'authentic' : null)
    if (version === 'stadium' && !c.stadium.enabled) return fail('OPTION_UNAVAILABLE', 'The Stadium version is not offered for this jersey.')
    if (version === 'authentic') {
      if (!c.authenticVersion.enabled) return fail('OPTION_UNAVAILABLE', 'The Authentic version is not offered for this jersey.')
      options.push({ code: 'authentic_version', label: 'Authentic', price: c.authenticVersion.price })
    }
    if (line.addOn) {
      const option = c[line.addOn]
      if (!option.enabled) return fail('OPTION_UNAVAILABLE', `${line.addOn === 'shorts' ? 'Shorts are' : 'Track is'} not offered for this jersey.`)
      addOn = line.addOn
      options.push({ code: line.addOn, label: line.addOn === 'shorts' ? 'Shorts' : 'Track', price: option.price })
    }
    if (personalisation) {
      if (!c.nameNumber.enabled) return fail('OPTION_UNAVAILABLE', 'Name & number printing is not offered for this jersey.')
      options.push({ code: 'name_number', label: 'Name & number', value: personalisation, price: c.nameNumber.price })
    }
  }

  const itemPrice = round(product.price + options.reduce((s, o) => s + o.price, 0))
  return {
    ok: true,
    productId: String(product._id),
    size: line.size,
    quantity: line.quantity,
    version,
    addOn,
    unitPrice: product.price,
    options,
    itemPrice,
    lineTotal: round(itemPrice * line.quantity),
  }
}

/** Prices every line from the stored products (one query). */
export async function quoteCart(request: Pick<QuoteRequest, 'items'>): Promise<{ items: CartLineQuote[]; subtotal: number; currency: 'QAR' }> {
  const ids = [...new Set(request.items.map((i) => i.productId))].map((id) => new Types.ObjectId(id))
  const products = await Product.find({ _id: { $in: ids } }).lean<(ProductDoc & { _id: Types.ObjectId })[]>()
  const byId = new Map(products.map((p) => [String(p._id), p]))
  const items = request.items.map((line) => priceCartLine(byId.get(line.productId) ?? null, line))
  const subtotal = round(items.reduce((s, i) => s + (i.ok ? i.lineTotal : 0), 0))
  return { items, subtotal, currency: 'QAR' }
}
