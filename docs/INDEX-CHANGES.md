# Proposed MongoDB index changes (NOT applied)

These are proposals only, for review and approval. None of them is declared in a
schema. Declaring one would make the next development start (`autoIndex` is on
when `NODE_ENV` is not `production`) build it on whatever database `.env` points
to. Nothing here has been run against any database.

**Do not use `npm run db:indexes` to apply these.** `syncIndexes` also **drops**
indexes the schemas do not declare. That includes `promotion_active` on
`coupons`, which exists on Atlas but is not in `coupon.model.ts`. Apply each
approved change on its own, with the `mongosh` command shown, at a quiet time.

| # | Collection | Change | Why | Priority |
|---|---|---|---|---|
| 1 | `checkoutsubmissions` | TTL index on `expiresAt` | Clears old duplicate-submission records automatically | Recommended before go-live |
| 2 | `products` | Keep `product_text` for now, or drop it after a decision | It is not used: storefront search uses a case-insensitive substring regex | Decision needed |
| 3 | `products` | Optional: an index for the "featured" sort per type | That sort currently runs in memory | Only when the catalogue grows (hundreds+) |
| 4 | `orders` | **None.** The customer order-history scan (B5) was fixed in the query | — | — |

## 1. `checkoutsubmissions` — TTL on `expiresAt`

`POST /api/checkout/orders` with an `Idempotency-Key` header stores one small
record per order attempt:

- the hashed key;
- a hash of the request;
- the answer (order number and amounts only; no address or contact).

Pending records expire after 2 minutes and completed ones after 24 hours. Until
the TTL index exists, the code ignores expired records and reuses them, so
nothing breaks. The collection simply keeps old records.

The model uses `autoCreate: false` and `autoIndex: false`, so the collection
appears only on the first order sent with the header.

```js
// mongosh, on the store database
db.checkoutsubmissions.createIndex({ expiresAt: 1 }, { name: 'expires_ttl', expireAfterSeconds: 0 })
```

## 2. `products.product_text`

The storefront and Admin search (`buildFilter` in `product.service.ts`) uses a
substring regex over `name.en`, `name.ar`, `team` and `brand`. It never uses
`$text`, so `product_text` is never used by a query. It still costs storage and
write time on every product save.

**Recommendation: keep it until the search strategy is decided.**

- If search stays substring-based, which matches partial words and suits the
  Arabic names, remove the index declaration from `product.model.ts` and then
  drop the index:
  ```js
  db.products.dropIndex('product_text')
  ```
- If relevance-ranked search is wanted later, switch the query to `$text`, or to
  Atlas Search, and keep the index.

The regex search does a collection scan of active products of the type. That is
fine at the current catalogue size (8 products). The `productSearch` rate limit
(60 searches per minute per IP) bounds the cost.

## 3. Featured sort (optional, later)

`sort=featured` is `{ isFeatured: -1, createdAt: -1, _id: -1 }`. With a `type`
filter, no index matches both the filter and this sort, so MongoDB sorts in
memory. That is negligible at the current size. If the catalogue reaches
several hundred products per type:

```js
db.products.createIndex(
  { type: 1, status: 1, isFeatured: -1, createdAt: -1, _id: -1 },
  { name: 'type_status_featured' }
)
```

If this is applied, add the same declaration to `product.model.ts` in the same
change, so the schema and the database stay in step.

## 4. Orders (B5): no index change

Customer order history matched `{ userId: X }`. That never used the partial
index `customer_orders` (`partialFilterExpression: { userId: { $type: 'objectId' } }`),
so it ran a full collection scan. The query now uses
`{ userId: { $eq: X, $type: 'objectId' } }`.

Read-only `explain()` results:

| Query | Plan |
|---|---|
| `{ userId }` (before) | `COLLSCAN` + `SORT` |
| `{ userId: { $eq, $type: 'objectId' } }` (after) | `IXSCAN customer_orders` |
| Account history with verified guest orders | `OR` of `IXSCAN customer_orders` and `IXSCAN contact_email` |

## Existing index not in the schema

`coupons.promotion_active` exists on Atlas but is not declared in
`coupon.model.ts`. It was left untouched. Before anyone runs `db:indexes`,
decide whether to declare it in the schema, which keeps it, or to drop it
deliberately.

## Schema fields added (no index, no migration)

These are new optional fields, written only by new orders and coupon uses. No
backfill is needed, because the code treats a missing value as the old
behaviour:

| Collection | Field | Meaning |
|---|---|---|
| `coupons` | `reservedCount` (default 0) | Uses held by unpaid orders; `usedCount + reservedCount ≤ usageLimit` |
| `orders` | `discount.couponStatus` (`reserved` / `redeemed` / `released`) | The order's coupon use. Orders without it follow the old counting rule |
| `couponredemptions` | `source` (`storefront` / `admin_manual`) | Manual-order holds are never released by the checkout hold timeout |
