import { Types } from 'mongoose'
import { Badge } from '../models/badge.model.js'
import { Product } from '../models/product.model.js'
import type { BadgeDoc, ProductDoc } from '../types/documents.js'
import type { OrderLineInput, QuoteRequest } from '../types/dto/requests.js'
import type { JerseyAddOn, OrderOptionCode } from '../types/enums.js'
import { normalizeCustomization } from './product.service.js'

/**
 * Server-side prices for cart lines. The browser sends only WHAT the customer
 * chose (product, size, version, add-on, name & number, quantity); every price
 * is read from the product stored in MongoDB. Prices sent by a browser are
 * never used. An order API must price its lines with `priceCartLine` too.
 *
 * Badges: a jersey line may add badges (`badgeIds`). Each must be one of the
 * product's own badges, active, with an image (the selectable badge patches;
 * text-only badges are product labels and cannot be bought), and is priced
 * from the saved badge record.
 */

export interface PricedLineBadge {
  id: string
  type: BadgeDoc['type']
  name: { en: string; ar: string }
  price: number
}

export type LeanBadge = BadgeDoc & { _id: Types.ObjectId }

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
      /** Every chosen add-on (checkout: at most one; Admin › Manual Order: Shorts and/or Track). */
      addOns: JerseyAddOn[]
      /** Product price (QAR). */
      unitPrice: number
      options: PricedLineOption[]
      /** Chosen badges with their saved prices. */
      badges: PricedLineBadge[]
      /** unitPrice + options + badges, for one item. */
      itemPrice: number
      lineTotal: number
    }
  | { ok: false; productId: string; code: string; message: string }

const round = (n: number) => Math.round(n * 100) / 100

/** A checkout line; Admin manual orders may also carry several add-ons (`addOns`). */
type Line = OrderLineInput & { addOns?: JerseyAddOn[] }

export function priceCartLine(
  product: (ProductDoc & { _id: Types.ObjectId }) | null,
  line: Line,
  badgesById: ReadonlyMap<string, LeanBadge> = new Map()
): CartLineQuote {
  const fail = (code: string, message: string): CartLineQuote => ({ ok: false, productId: line.productId, code, message })
  if (!product || product.status !== 'active') return fail('PRODUCT_UNAVAILABLE', 'This product is no longer available.')
  const variant = product.variants.find((v) => v.size === line.size)
  if (!variant?.isAvailable) return fail('SIZE_UNAVAILABLE', `Size ${line.size} is not available.`)

  const options: PricedLineOption[] = []
  let version: 'stadium' | 'authentic' | null = null
  let addOn: 'shorts' | 'track' | null = null
  const addOns: JerseyAddOn[] = [...new Set([...(line.addOn ? [line.addOn] : []), ...(line.addOns ?? [])])]
  const personalisation = [line.nameNumber?.name?.trim(), line.nameNumber?.number?.trim()].filter(Boolean).join(' ')

  const badges: PricedLineBadge[] = []
  if (line.badgeIds.length) {
    if (product.type !== 'jersey') return fail('OPTION_UNAVAILABLE', 'Badges can only be added to jerseys.')
    if (new Set(line.badgeIds).size !== line.badgeIds.length) return fail('OPTION_UNAVAILABLE', 'A badge was selected twice.')
    const assigned = new Set(product.badgeIds.map(String))
    for (const id of line.badgeIds) {
      const badge = badgesById.get(id)
      if (!assigned.has(id) || !badge || !badge.isActive || !badge.image?.url) {
        return fail('OPTION_UNAVAILABLE', 'A selected badge is no longer offered for this jersey.')
      }
      badges.push({ id, type: badge.type, name: { en: badge.name.en, ar: badge.name.ar }, price: badge.price })
    }
  }

  if (product.type === 'shoe' || product.type === 'clothes') {
    // Jersey-only options are rejected explicitly for every other product type.
    if (line.version || addOns.length || personalisation) {
      return fail('OPTION_UNAVAILABLE', product.type === 'shoe' ? 'Shoes have no jersey options.' : 'Clothes have no jersey options.')
    }
  } else if (product.type === 'jersey') {
    const c = normalizeCustomization(product.customization)
    // Default version: Stadium when offered, else Authentic when offered, else none
    // (a jersey without version options is sold at its product price).
    version = line.version ?? (c.stadium.enabled ? 'stadium' : c.authenticVersion.enabled ? 'authentic' : null)
    if (version === 'stadium' && !c.stadium.enabled) return fail('OPTION_UNAVAILABLE', 'The Stadium version is not offered for this jersey.')
    if (version === 'authentic') {
      if (!c.authenticVersion.enabled) return fail('OPTION_UNAVAILABLE', 'The Authentic version is not offered for this jersey.')
      options.push({ code: 'authentic_version', label: 'Authentic', price: c.authenticVersion.price })
    }
    for (const code of addOns) {
      const option = c[code]
      if (!option.enabled) return fail('OPTION_UNAVAILABLE', `${code === 'shorts' ? 'Shorts are' : 'Track is'} not offered for this jersey.`)
      addOn ??= code
      options.push({ code, label: code === 'shorts' ? 'Shorts' : 'Track', price: option.price })
    }
    if (personalisation) {
      if (!c.nameNumber.enabled) return fail('OPTION_UNAVAILABLE', 'Name & number printing is not offered for this jersey.')
      options.push({ code: 'name_number', label: 'Name & number', value: personalisation, price: c.nameNumber.price })
    }
  } else {
    return fail('PRODUCT_UNAVAILABLE', 'This product type cannot be priced.')
  }

  const itemPrice = round(product.price + options.reduce((s, o) => s + o.price, 0) + badges.reduce((s, b) => s + b.price, 0))
  return {
    ok: true,
    productId: String(product._id),
    size: line.size,
    quantity: line.quantity,
    version,
    addOn,
    addOns,
    unitPrice: product.price,
    options,
    badges,
    itemPrice,
    lineTotal: round(itemPrice * line.quantity),
  }
}

/** Prices every line from the stored products (one query). */
export async function quoteCart(request: Pick<QuoteRequest, 'items'>): Promise<{ items: CartLineQuote[]; subtotal: number; currency: 'QAR' }> {
  const ids = [...new Set(request.items.map((i) => i.productId))].map((id) => new Types.ObjectId(id))
  const badgeIds = [...new Set(request.items.flatMap((i) => i.badgeIds ?? []))].map((id) => new Types.ObjectId(id))
  const [products, badges] = await Promise.all([
    Product.find({ _id: { $in: ids } }).lean<(ProductDoc & { _id: Types.ObjectId })[]>(),
    badgeIds.length ? Badge.find({ _id: { $in: badgeIds } }).lean<LeanBadge[]>() : Promise.resolve([] as LeanBadge[]),
  ])
  const byId = new Map(products.map((p) => [String(p._id), p]))
  const badgesById = new Map(badges.map((b) => [String(b._id), b]))
  const items = request.items.map((line) => priceCartLine(byId.get(line.productId) ?? null, line, badgesById))
  const subtotal = round(items.reduce((s, i) => s + (i.ok ? i.lineTotal : 0), 0))
  return { items, subtotal, currency: 'QAR' }
}
