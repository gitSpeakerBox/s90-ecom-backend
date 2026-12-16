import { Types } from 'mongoose'
import { Cart } from '../models/cart.model.js'
import type { CartLineDoc } from '../types/documents.js'
import { LIMITS } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import type { AddCartItemInput, UpdateCartItemInput } from '../validation/cart.schemas.js'

/**
 * The signed-in customer's cart. Every function takes the account ID from the
 * server-side session (never an ID or email sent by the browser), so a
 * customer can only ever read or change their own cart.
 */

/** A cart line as the storefront uses it. */
export interface CartLineDto {
  productSlug: string
  productId?: string
  size: string
  quantity: number
  selection?: { version?: string; addOn?: string; nameNumber?: { name?: string; number?: string }; badgeIds?: string[] }
  options?: string[]
  price: number
  name?: string
  image?: string
  brandOrTeam?: string
  addedAt: number
}

export interface CartDto {
  items: CartLineDto[]
  updatedAt: string | null
}

/** Same line: same product, size and option notes (the storefront's cartLineKey). */
function lineKey(line: { productSlug: string; size?: string; options?: string[] }): string {
  return [line.productSlug, line.size ?? '', (line.options ?? []).join('|')].join('::')
}

function toDto(line: CartLineDoc): CartLineDto {
  const sel = line.selection
  const selection = sel
    ? {
        ...(sel.version ? { version: sel.version } : {}),
        ...(sel.addOn ? { addOn: sel.addOn } : {}),
        ...(sel.nameNumber && (sel.nameNumber.name || sel.nameNumber.number)
          ? { nameNumber: { ...(sel.nameNumber.name ? { name: sel.nameNumber.name } : {}), ...(sel.nameNumber.number ? { number: sel.nameNumber.number } : {}) } }
          : {}),
        ...(sel.badgeIds?.length ? { badgeIds: sel.badgeIds.map(String) } : {}),
      }
    : undefined
  return {
    productSlug: line.productSlug,
    ...(line.productId ? { productId: String(line.productId) } : {}),
    size: line.size ?? '',
    quantity: line.quantity,
    ...(selection && Object.keys(selection).length ? { selection } : {}),
    ...(line.options?.length ? { options: [...line.options] } : {}),
    price: line.price,
    ...(line.name ? { name: line.name } : {}),
    ...(line.image ? { image: line.image } : {}),
    ...(line.brandOrTeam ? { brandOrTeam: line.brandOrTeam } : {}),
    addedAt: new Date(line.addedAt).getTime(),
  }
}

function toCartDto(cart: { items: CartLineDoc[]; updatedAt?: Date } | null): CartDto {
  return { items: (cart?.items ?? []).map(toDto), updatedAt: cart?.updatedAt ? cart.updatedAt.toISOString() : null }
}

export async function getCart(userId: Types.ObjectId): Promise<CartDto> {
  return toCartDto(await Cart.findOne({ userId }).lean())
}

const isDuplicateKey = (err: unknown) => (err as { code?: number } | null)?.code === 11000

/**
 * Applies `change` to the latest saved lines. The write only succeeds if
 * nobody changed the cart in between (`rev`); otherwise it starts again from
 * the newer cart, so simultaneous requests (two tabs, two devices) never undo
 * each other.
 */
async function changeCart(userId: Types.ObjectId, change: (lines: CartLineDoc[]) => CartLineDoc[]): Promise<CartDto> {
  for (let attempt = 0; attempt < 20; attempt++) {
    // Another change won the race: wait a moment (random, so retries do not collide again).
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20 * Math.min(attempt, 5)))
    const current = await Cart.findOne({ userId }).lean()
    const next = change((current?.items ?? []).map((l) => ({ ...l, options: [...(l.options ?? [])] })))
    if (!current) {
      try {
        return toCartDto((await Cart.create({ userId, items: next, rev: 1 })).toObject())
      } catch (err) {
        if (isDuplicateKey(err)) continue // created at the same moment by another request
        throw err
      }
    }
    const saved = await Cart.findOneAndUpdate(
      { _id: current._id, rev: current.rev },
      { $set: { items: next }, $inc: { rev: 1 } },
      { returnDocument: 'after', runValidators: true, lean: true }
    )
    if (saved) return toCartDto(saved)
  }
  throw new AppError(409, 'CART_BUSY', 'Your bag was being updated. Please try again.')
}

export function addCartItem(userId: Types.ObjectId, input: AddCartItemInput): Promise<CartDto> {
  return changeCart(userId, (lines) => {
    const key = lineKey(input)
    const index = lines.findIndex((l) => lineKey(l) === key)
    const existing = lines[index]
    if (existing) {
      lines[index] = { ...existing, quantity: Math.min(LIMITS.quantityMax, existing.quantity + input.quantity), price: input.price }
      return lines
    }
    if (lines.length >= LIMITS.orderItemsMax) {
      throw new AppError(409, 'CART_FULL', `Your bag can hold up to ${LIMITS.orderItemsMax} different items.`)
    }
    const sel = input.selection
    const line: CartLineDoc = {
      productSlug: input.productSlug,
      ...(input.productId ? { productId: new Types.ObjectId(input.productId) } : {}),
      size: input.size,
      quantity: input.quantity,
      ...(sel
        ? {
            selection: {
              ...(sel.version ? { version: sel.version } : {}),
              ...(sel.addOn ? { addOn: sel.addOn } : {}),
              ...(sel.nameNumber && (sel.nameNumber.name || sel.nameNumber.number) ? { nameNumber: sel.nameNumber } : {}),
              ...(sel.badgeIds?.length ? { badgeIds: sel.badgeIds.map((id) => new Types.ObjectId(id)) } : {}),
            },
          }
        : {}),
      options: input.options,
      price: input.price,
      ...(input.name ? { name: input.name } : {}),
      ...(input.image ? { image: input.image } : {}),
      ...(input.brandOrTeam ? { brandOrTeam: input.brandOrTeam } : {}),
      addedAt: input.addedAt ? new Date(input.addedAt) : new Date(),
    }
    return [line, ...lines]
  })
}

/** Sets a line's quantity; 0 removes it. A line that is no longer there is left alone. */
export function updateCartItem(userId: Types.ObjectId, input: UpdateCartItemInput): Promise<CartDto> {
  return changeCart(userId, (lines) => {
    const key = lineKey(input)
    if (input.quantity === 0) return lines.filter((l) => lineKey(l) !== key)
    return lines.map((l) => (lineKey(l) === key ? { ...l, quantity: input.quantity } : l))
  })
}

export async function clearCart(userId: Types.ObjectId): Promise<CartDto> {
  return changeCart(userId, () => [])
}
