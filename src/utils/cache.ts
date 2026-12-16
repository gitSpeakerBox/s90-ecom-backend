/**
 * Small in-process cache for PUBLIC storefront data that every visitor sees
 * the same way (product lists and pages, filter options, categories, banners).
 *
 * Never used for personal data, carts, checkout totals, coupon decisions,
 * settings used for prices, or payment status.
 *
 * Entries expire after their TTL and are all dropped when the Admin changes
 * the catalogue (`invalidateStorefrontCache`, called for every successful
 * change to products, categories, badges or banners). With several API
 * instances, another instance may show the previous data until its TTL ends.
 * Concurrent misses for the same key share one database call.
 */

const MAX_ENTRIES = 500

interface Entry {
  expiresAt: number
  value: Promise<unknown>
}

const entries = new Map<string, Entry>()
let generation = 0

/** The cached value for `key`, or `load()` (kept for `ttlMs`; a failed load is not kept). */
export function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now()
  const hit = entries.get(key)
  if (hit && hit.expiresAt > now) return hit.value as Promise<T>
  if (entries.size >= MAX_ENTRIES) {
    for (const [k, e] of entries) if (e.expiresAt <= now) entries.delete(k)
    // Still full: drop the oldest entries (Map keeps insertion order).
    for (const k of entries.keys()) {
      if (entries.size < MAX_ENTRIES) break
      entries.delete(k)
    }
  }
  const startedIn = generation
  const value = load()
  entries.set(key, { expiresAt: now + ttlMs, value })
  value.then(
    () => {
      // Data loaded before an Admin change finished must not outlive it.
      if (startedIn !== generation && entries.get(key)?.value === value) entries.delete(key)
    },
    () => {
      if (entries.get(key)?.value === value) entries.delete(key)
    }
  )
  return value
}

/** Drops every cached storefront entry (after an Admin change to the catalogue). */
export function invalidateStorefrontCache(): void {
  generation += 1
  entries.clear()
}

/** Cache key from a query object (stable key order). */
export function cacheKey(prefix: string, query: object): string {
  const sorted = Object.keys(query)
    .sort()
    .map((k) => [k, (query as Record<string, unknown>)[k]])
  return `${prefix}:${JSON.stringify(sorted)}`
}
