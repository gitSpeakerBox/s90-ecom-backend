# S90 Stores — Products API

Base URL (local): `http://localhost:4000`. Money is in **QAR** (at most 2 decimals); the frontend converts for display.
Errors have the usual shape `{ "error": { "code", "message", "details"? }, "requestId" }`.

| | Storefront | Admin |
|---|---|---|
| Base path | `/api/products` | `/api/admin/products` |
| Who | anyone | admin session (see [AUTH-API.md](AUTH-API.md)) with `products:read` / `products:write` (admin and staff) |
| Sees | `active` products with at least one available size | every status (`draft`, `active`, `blocked`) |
| Changes need | — | `X-CSRF-Token` header |

Without an admin session every `/api/admin/products` route answers `401 UNAUTHENTICATED` (customers included);
an account lacking the permission gets `403 FORBIDDEN`.

**Stock is unlimited.** Nothing counts or deducts quantities. Availability is controlled only by:
- **Product status:** `active` = on sale, `draft` = hidden, `blocked` = hidden.
- **Each size's `isAvailable` switch.**

---

## Product object (`ProductResponse`)

```json
{
  "id": "6b0e795dfe3ef46b73b0308c",
  "type": "jersey",                       // jersey | shoe | clothes
  "status": "active",                     // draft | active | blocked
  "slug": "barcelona-home-jersey-2026",   // unique, lowercase-hyphenated
  "sku": "BAR-H-26",                      // unique, upper-cased
  "name":        { "en": "Barcelona Home Jersey 2026", "ar": "قميص برشلونة الأساسي 2026" },
  "description": { "en": "…", "ar": "…" },
  "features": [ { "en": "…", "ar": "…" } ],
  "brand": "Nike",
  "team": "Barcelona",
  "categoryIds": ["…"],                   // REQUIRED: at least one category of the same type (new ones must be active)
  "badgeIds": ["…"],
  "images": [                             // first = main image; Cloudinary only
    { "url": "https://res.cloudinary.com/<cloud>/image/upload/v1/s90sport/products/abc123.jpg",
      "publicId": "s90sport/products/abc123", "width": 1200, "height": 1500 }
  ],
  "variants": [                           // sizes: jersey XS–XXL, shoe 39–45, clothes XXS–4XL like jerseys (strings)
    { "size": "S", "isAvailable": true },
    { "size": "M", "isAvailable": false },
    { "size": "L", "sku": "BAR-H-26-L", "isAvailable": true }
  ],
  "price": 260,
  "originalPrice": 300,                   // optional "was" price, must be > price
  "currency": "QAR",
  "attributes": { "material": "Polyester", "colorFamily": "red", "color": "…", "colorHex": "#aa0000", "fit": "…",
                  "upperMaterial": "…", "liningMaterial": "…", "soleMaterial": "…", "closureType": "…" },
  "customization": {                      // jerseys only; an enabled paid option needs a price > 0
    "nameNumber":       { "enabled": true,  "price": 25 },
    "stadium":          { "enabled": true },               // default version, sold at `price` (default: on)
    "authenticVersion": { "enabled": false, "price": 0 },  // Authentic version: + price
    "shorts":           { "enabled": true,  "price": 30 },  // add-on: + price
    "track":            { "enabled": false, "price": 0 }    // add-on: + price
  },                                      // a jersey needs Stadium and/or Authentic enabled
  "isFeatured": false,
  "createdAt": "2026-12-01T07:38:05.918Z",
  "updatedAt": "2026-12-01T07:38:09.404Z"
}
```

Rules enforced on every write:
- **Uniqueness:** the slug, the SKU, and size SKUs across all products.
- **Sizes:** each size must belong to the product type, and can appear only once.
- **References:** categories must exist and match the product type; badges must exist.
- **Prices:** money values have at most 2 decimals, and a "was" price must be higher than the price.
- **Options:** jerseys only.
- **Publishing:** `active` requires at least one image and one available size.
- **Arabic fields** must contain Arabic text.

---

## Storefront

### `GET /api/products`: list, filter, search, sort, paginate

| Query | Example | Meaning |
|---|---|---|
| `type` | `jersey` | `jersey`, `shoe` or `clothes` |
| `category` | `club-jerseys` or an ID | category **and its sub-categories** (active ones) |
| `sizes` | `M,L` / `41,42` | has one of these sizes **available** |
| `teams` | `Barcelona,Real Madrid` | exact team, case-insensitive |
| `brands` | `nike,adidas` | exact brand, case-insensitive |
| `colors` | `red,black` | `attributes.colorFamily` |
| `minPrice`, `maxPrice` | `100`, `300` | QAR, inclusive |
| `featured` | `true` | featured only |
| `q` | `barcel`, `قميص` | search in English/Arabic name, team, brand (partial words) |
| `sort` | `featured` (default), `newest`, `price-asc`, `price-desc` | |
| `page`, `limit` | `1`, `24` | page ≥ 1; limit 1–100 (default 24) |

Response `200` returns `PaginatedResponse<ProductCardResponse>`:

```json
{
  "data": [
    {
      "id": "6b0e795ffe3ef46b73b0308f",
      "slug": "runner-shoe",
      "type": "shoe",
      "name": { "en": "Runner Shoe", "ar": "حذاء جري" },
      "brand": "Adidas",
      "price": 400,
      "originalPrice": 450,
      "currency": "QAR",
      "image": "https://res.cloudinary.com/…/s90sport/products/cabe9a9dac17.png",
      "availableSizes": ["40", "41", "42"],
      "isFeatured": false,
      "badges": [ { "id": "…", "type": "normal", "name": { "en": "Champions", "ar": "أبطال" }, "price": 15, "style": "light" } ]
    }
  ],
  "pagination": { "page": 2, "limit": 1, "total": 2, "totalPages": 2 }
}
```

Invalid query values → `400 VALIDATION_ERROR` listing every problem (e.g. `limit` > 100, unknown `sort`, `maxPrice` < `minPrice`).
An unknown category → empty list.

### `GET /api/products/:id` and `GET /api/products/slug/:slug`: product page

Response `200` is `ProductDetailResponse`: the product object above, but `categoryIds` and `badgeIds` are replaced by resolved, active
`categories: [{ id, slug, name, type }]` and `badges: [{ id, type, name, image?, price, style }]`.
Draft, blocked, unknown or malformed IDs → `404 PRODUCT_NOT_FOUND`.

---

## Admin

All responses are `{ "data": ProductResponse }`, except the list, which is paginated, and DELETE, which returns `204`.

| Method & path | Permission | Body | Notes |
|---|---|---|---|
| `GET /api/admin/products` | read | — | Same filters as the storefront, plus `status`; `q` also matches SKUs and slugs; default sort `newest`; returns full product objects |
| `GET /api/admin/products/:id` | read | — | Any status |
| `GET /api/admin/products/slug/:slug` | read | — | |
| `POST /api/admin/products` | write | JSON **or** multipart (below) | `201` |
| `PATCH /api/admin/products/:id` | write | partial JSON | |
| `DELETE /api/admin/products/:id` | write | — | `204`; also removes it from wishlists (transaction) and deletes its images from Cloudinary |
| `PATCH /api/admin/products/:id/status` | write | `{ "status": "active" \| "draft" \| "blocked" }` | Block = `blocked`, unblock/publish = `active` |
| `PATCH /api/admin/products/:id/variants/:size` | write | `{ "isAvailable": false }` | One size on/off |
| `POST /api/admin/products/:id/images` | write | multipart `images` (1–12 files) | `201`; appended |
| `PUT /api/admin/products/:id/images` | write | multipart `publicId` + `image` | Replace one image in place |
| `DELETE /api/admin/products/:id/images?publicId=…` | write | — | Remove one image |
| `PATCH /api/admin/products/:id/images/order` | write | `{ "publicIds": [...] }` | Must list every image once; first = main |

### Create: JSON

```http
POST /api/admin/products
Content-Type: application/json
X-CSRF-Token: <csrfToken>

{
  "type": "jersey",
  "status": "draft",
  "slug": "barcelona-home-jersey-2026",
  "sku": "BAR-H-26",
  "name": { "en": "Barcelona Home Jersey 2026", "ar": "قميص برشلونة الأساسي 2026" },
  "description": { "en": "Breathable match-day jersey.", "ar": "قميص مريح ليوم المباراة." },
  "team": "Barcelona",
  "brand": "Nike",
  "categoryIds": ["<jersey category id>"],
  "badgeIds": ["<badge id>"],
  "variants": [ { "size": "S" }, { "size": "M" }, { "size": "L" } ],
  "price": 250,
  "originalPrice": 300,
  "customization": { "nameNumber": { "enabled": true, "price": 25 } }
}
```

- **Required:** `type`, `slug`, `sku`, `name.en` and `name.ar`, `price`.
- **Defaults:** `status` is `draft`; lists default to empty; options are off.
- **Ignored:** `images` and unknown fields such as `stockQuantity`. Images are only accepted as file uploads.

### Create: with images in one request (multipart)

```http
POST /api/admin/products
Content-Type: multipart/form-data; boundary=…
X-CSRF-Token: <csrfToken>

data   = {"type":"shoe","status":"active","slug":"runner-shoe","sku":"RUN-1", … }   (the JSON above, as text)
images = front.jpg
images = side.png
```

Everything that can be checked happens **before** anything is uploaded:
- the fields and every cross-field rule;
- the references, slug and SKUs;
- the file types and sizes.

The files are then uploaded to Cloudinary, in the order sent, and the product is saved. If saving fails, the uploaded files are deleted again.

### Update: partial JSON

`PATCH /api/admin/products/:id` with any subset of the create fields.
- **Fields not sent keep their stored values.**
- **Objects and lists you send replace the stored value:** `name`, `description`, `variants`, `categoryIds`, `badgeIds`, `attributes`, `features`.
- **`customization` is merged per option.** For example, `{"customization":{"shorts":{"enabled":true,"price":30}}}` leaves name & number as it was.
- **`null` clears an optional field:** `description`, `brand`, `team`, `originalPrice`.
- An empty body → `400`.

### Images

- **Accepted files:** JPEG, PNG, WebP or AVIF, detected from the file's bytes (the file name and MIME type are not trusted), **at most 5 MB each**.
- **Limits:** at most 12 images per product, and at most 12 files per request.
- **Storage:** files go to Cloudinary from the server, using the API secret, which never leaves the server. Cloudinary re-checks the format.
- **What MongoDB stores:** only `url`, `publicId`, `width` and `height`. Never base64.
- **Replacement order:** the new file is uploaded and the product updated **before** the old file is deleted. A failed upload leaves the old image untouched.
- **Removing images:** deleting the product or removing an image deletes the Cloudinary file **after** the database change.
  - If Cloudinary can't be reached at that moment, the request still succeeds and the server log lists the public ID for manual clean-up.
  - Only public IDs stored on the product are ever deleted.
- **When Cloudinary is not configured:** image endpoints answer `503 IMAGE_STORAGE_UNAVAILABLE`. JSON create and update still work.

Multipart replace example: form fields `publicId=s90sport/products/abc123` and `image=<file>`.

### Error codes

| HTTP | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Invalid body/query; `details` lists every field |
| 400 | `INVALID_REFERENCE` | Unknown category/badge, or a category of the other type |
| 400 | `INVALID_IMAGE` | Not JPEG/PNG/WebP/AVIF, or empty; `details: [{ file, message }]` |
| 400 | `TOO_MANY_IMAGES`, `TOO_MANY_FILES`, `UNEXPECTED_FILE`, `INVALID_JSON` | Upload problems |
| 400 | `IMAGE_ORDER_MISMATCH` | Reorder list is not exactly the product's images |
| 404 | `PRODUCT_NOT_FOUND`, `IMAGE_NOT_FOUND`, `VARIANT_NOT_FOUND` | |
| 409 | `SLUG_TAKEN`, `SKU_TAKEN`, `VARIANT_SKU_TAKEN` | Uniqueness |
| 409 | `LAST_IMAGE` | Removing the only image of an active product |
| 409 | `IMAGES_CHANGED` | Images changed during a reorder |
| 413 | `FILE_TOO_LARGE` | A file over 5 MB |
| 502 | `IMAGE_UPLOAD_FAILED` | Cloudinary rejected or failed the upload (nothing is kept) |
| 503 | `IMAGE_STORAGE_UNAVAILABLE` | Cloudinary not configured |

Validation example (`400`):

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request data is invalid.",
    "details": [
      { "path": "name.ar", "message": "must contain Arabic text" },
      { "path": "price", "message": "must have at most 2 decimals" },
      { "path": "variants.0.size", "message": "\"42\" is not a jersey size" },
      { "path": "variants.2.size", "message": "size \"S\" is listed twice" },
      { "path": "customization.shorts.price", "message": "must be greater than 0 when enabled" }
    ]
  },
  "requestId": "ec0e6e05-7641-4380-b606-fd841a4bfc7d"
}
```

---

## Jersey options

| Option | Admin setting | Customer price |
|---|---|---|
| Stadium | `customization.stadium.enabled` (on by default) | product `price` |
| Authentic | `customization.authenticVersion` `{ enabled, price }` | `price` + Authentic price |
| Shorts / Track | `customization.shorts` / `customization.track` `{ enabled, price }` | + the add-on's price (one add-on per item) |

- Prices are validated on the server: an enabled option needs a price > 0, and options are for jerseys only.
- Products saved before `stadium` / `track` existed are read as Stadium on and Track off, so no migration is needed. The defaults are written on the next save.
- Storefront responses report disabled options as `{ "enabled": false, "price": 0 }`.

## Categories

| Method & path | Access | Notes |
|---|---|---|
| `GET /api/categories?type=jersey\|shoe\|clothes&menu=true` | public | Active categories only |
| `GET /api/admin/categories?type=` | `products:read` | Every category, with `productCount` |
| `POST /api/admin/categories` | `catalog:write` | `{ name: { en, ar }, type, isActive?, showInMenu?, menuOrder?, slug? }`. The slug is generated from `name.en` when omitted. JSON only: categories have no image. |
| `PATCH /api/admin/categories/:id` | `catalog:write` | Partial update (JSON), at least one field. |
| `DELETE /api/admin/categories/:id` | `catalog:write` | Removes the category from MongoDB. Refused with `409 CATEGORY_IN_USE` while products use it (reassign them first; products are never changed) or banners link to it, and `409 CATEGORY_HAS_CHILDREN` while it has sub-categories. |

**Rules:**
- **Duplicate name:** a category of the same type with the same English or Arabic name returns `409 CATEGORY_NAME_TAKEN`.
- **Type change:** changing a category's type while products are assigned to it returns `409 CATEGORY_IN_USE`.
- **Inactive categories:** an inactive category disappears from the storefront. Its products keep the category.

## Badges

Normal badges and sponsor badges share the one `badges` collection (`type: normal | sponsor`). Products reference badges by ID (`badgeIds`).

| Method & path | Access | Notes |
|---|---|---|
| `GET /api/admin/badges` | `products:read` | Every badge (active and inactive, both types), newest first, with `productCount` |
| `POST /api/admin/badges` | `catalog:write` | `{ type, name: { en, ar }, price?, style?, isActive? }` as JSON, or multipart with these fields as JSON in `data` and an `image` file (PNG, JPEG, WebP or AVIF; uploaded to Cloudinary). A sponsor badge needs an image (its logo). |
| `PATCH /api/admin/badges/:id` | `catalog:write` | Partial update, same body (JSON or multipart). A new `image` file replaces the old one; `removeImage: true` clears it (not allowed for a sponsor badge). Products keep the badge. |
| `DELETE /api/admin/badges/:id` | `catalog:write` | Deletes the badge and removes it from every product that carries it, in one transaction (their other badges are kept; orders keep their snapshot). Responds `200 { data: { removedFromProducts } }`. |

**Rules:**
- **Duplicate name:** badge names (`name.en`) are unique across both types, ignoring case: `409 BADGE_NAME_TAKEN`.
- **Images** are never sent as URLs, only as uploaded files.
- **Inactive badges** stay on their products but are not shown on the storefront.

## Banners (Hero Banners / Sub Banners)

| Method & path | Access | Notes |
|---|---|---|
| `GET /api/banners?placement=&kind=hero\|sub` | public | Active banners only, in display order (`displayOrder`, then oldest first). Banners linked to an inactive category are left out (Home hero banners never are: they have no category). Each banner has a resolved `href` (see below). |
| `GET /api/admin/banners` | `dashboard:read` | Every banner, active and blocked. |
| `POST /api/admin/banners` | `catalog:write` | Multipart: `{ kind, placement, categoryId, content?: { text: { en?, ar? } }, displayOrder?, isActive? }` as JSON in `data`, plus the `image` file (required, uploaded to Cloudinary). |
| `PATCH /api/admin/banners/:id` | `catalog:write` | Partial update, as JSON or multipart with a new `image`. The old image is deleted after the save. Changing `placement` moves the banner. |
| `DELETE /api/admin/banners/:id` | `catalog:write` | Deletes the banner, then its Cloudinary image. |

`placement` sets where a banner appears. The Admin Hero form's Banner Type (plus Product Type for Home banners) and the Sub form's Section (Home Jerseys, Home Shoes, Home Clothes, Jerseys page, Shoes page, Clothes page) map to:

| Admin selection | Hero `placement` → storefront | Sub `placement` → storefront |
|---|---|---|
| Home, Jersey | `home-jerseys`: Home page slider, opens `/jerseys` | `home-jerseys-strip`: Home page jerseys row |
| Home, Shoes | `home-shoes`: Home page slider, opens `/shoes` | `home-shoes-strip`: Home page shoes row |
| Home, Clothes | `home-clothes`: Home page slider, opens `/clothes` | `home-clothes-strip`: Home page clothes row |
| Jerseys | `jerseys-page`: `/jerseys` hero | `jerseys-page-cards`: `/jerseys` cards |
| Shoes | `shoes-page`: `/shoes` hero | `shoes-page-cards`: `/shoes` cards |
| Clothes | `clothes-page`: `/clothes` hero | `clothes-page-cards`: `/clothes` cards |

A hero banner only accepts hero placements, and a sub banner only accepts sub placements (`400` otherwise).

The three Home hero placements are shown in one combined Home slider.

Hero banner rules (`400` otherwise):
- **Home hero** (`home-jerseys`, `home-shoes`, `home-clothes`): the placement is the product type. A `categoryId` is rejected; no `link` is needed.
- **Page hero** (`jerseys-page`, `shoes-page`, `clothes-page`): `categoryId` is required and must be a category of that page's product type.
- **Sub banners:** they need a `categoryId` or a `link`. A `categoryId` must be a category of the section's product type: `home-jerseys-strip` and `jerseys-page-cards` → jersey, `home-shoes-strip` and `shoes-page-cards` → shoe, `home-clothes-strip` and `clothes-page-cards` → clothes. This is checked on create, and on update when `kind`, `placement` or `categoryId` changes.

`href` in every banner response is where the banner opens, resolved by the backend:
- Home hero → `/jerseys`, `/shoes` or `/clothes`;
- otherwise the category → `/collection/<slug>`;
- otherwise `link`, or `null`.

The Admin hero form edits only the caption (`content.text`, `{ en?, ar? }`). `eyebrow`, `title` and `buttonLabel` are still accepted by the API, and `displayOrder` still orders slides within a section.

## Coupons (Admin › Coupons)

A coupon can be a storefront promotion, a discount code, or both:

- **Promotion:** English and Arabic `name`, `productTypes`, an optional `categoryId` and an optional checkout `code`. No image is needed; an `image` saved with an older promotion stays on its record.
  - `productTypes` is any non-empty set of `jersey`, `shoe`, `clothes` (the Admin offers one type, Jerseys & Shoes, or all three). Coupons saved as `["jersey","shoe"]` do not cover Clothes until an admin edits them to "All product types".
  - A category is allowed only with a single product type. Without one, the coupon applies to the whole product type(s).
  - Active promotions are announced in the green scrolling bar between the top bar and the navigation on every storefront page as "NAME — 20% OFF" (name in the site language and the discount; flat amounts in the customer's currency), and offered at checkout. There are no coupon banners on the Jerseys / Shoes pages or the listings any more.
- **Discount code:** coupons created before Admin › Coupons existed have only a `code`. Manual orders and the checkout code field still apply them; the announcement bar does not show them.

Discount fields:
- `discountType` is `percentage` or `fixed`.
- `value` is the discount: a percentage above 0 and up to 100, or a fixed amount in QAR.
- `minSubtotal` is the minimum eligible order amount in QAR, stored separately from `value`.
  - For a percentage it is optional; `null` means any order.
  - For a flat discount it is required, must be at least **QAR 200** (the Admin form's default), and the discount cannot exceed it.
- The storefront converts amounts to the customer's currency.

Promotions saved with the earlier single `productType` field are read as a one-item `productTypes` list, and converted to `productTypes` when they are next saved. A flat promotion saved before the minimum existed can still be activated or deactivated; the QAR 200 rule applies when its discount is next changed.

| Method & path | Access | Notes |
|---|---|---|
| `GET /api/coupons/active?productType=&categoryId=` | public | Active promotions inside their validity window; without a query, all of them (the storefront's green coupon announcement bar uses this and refreshes it every minute and when the tab is shown again). A coupon for both types is included for either type. With `categoryId`, returns only that category's coupons plus the whole-type ones. Coupons of an inactive category are left out. Response fields: `id`, `name`, `productTypes`, `category`, `discountType`, `value`, `minSubtotal`, `code` (null when none), `image` (`{ url }` of an image saved with an older promotion, else null). Limits, usage counts and Cloudinary IDs are never sent. `Cache-Control: no-cache`. |
| `GET /api/admin/coupons?q=&productType=&active=` | `dashboard:read` | Every coupon, active and inactive, newest first. `q` searches the names and the code. |
| `GET /api/admin/coupons/:id` | `dashboard:read` | One coupon, with its `category`. |
| `POST /api/admin/coupons` | `coupons:write` | JSON `{ name: { en, ar }, code?, productTypes, categoryId?, discountType, value, minSubtotal?, isActive? }`. No image is needed (the Admin form no longer has one). Multipart with the fields as JSON in `data` and an optional `image` file is still accepted; the image is uploaded only after the data passes validation. |
| `PATCH /api/admin/coupons/:id` | `coupons:write` | Partial update, as JSON (an image saved earlier is kept untouched) or multipart with a new `image` (the old one is then deleted after the save). `categoryId: null`, `minSubtotal: null` and `code: null` clear those fields. |
| `DELETE /api/admin/coupons/:id` | `coupons:write` | Deletes the coupon, then its Cloudinary image if it has one. Orders keep the code they were placed with. |

Validation errors return `400`:
- no product type, or the same type listed twice
- a category that doesn't exist, is of another type, or is set when both types are selected
- a promotion without an image
- a percentage of 0 or less, or above 100
- a flat discount without a minimum, with a minimum below QAR 200, or with a discount above its minimum
- more than 2 decimals
- an Arabic name with no Arabic letters

After deploying, run `npm run db:indexes`:
- `code_unique` now covers only coupons that have a code.
- `promotion_types_active`, which replaces `promotion_active`, serves the storefront query.

## Settings: delivery countries, currencies and shipping charges

Stored in the existing `settings` collection under key `shipping` and managed in Admin › Settings › Shipping & Delivery. Each delivery country has its own saved configuration: name, flag, currency (code, symbol, rate from QAR, decimals), shipping charge, delivery days and active status. The storefront's country / currency selector, prices, cart, checkout shipping and delivery estimate all come from it; there is no hardcoded country list.

| Method & path | Access | Notes |
|---|---|---|
| `GET /api/settings/shipping/countries` | public | `{ configured, countries: [{ code, name: { en, ar }, flag, dialCode?, currency: { code, symbol, exchangeRate, decimals } }] }`: **active** countries only, without charges. Until the setting is first saved (`configured: false`) these are the store's original countries (QA, IN, SA, OM, AE). |
| `GET /api/settings/:key` | public | `{ key, value, updatedAt }`. `value` is `null` until an admin saves the setting. |
| `GET /api/admin/settings/shipping` | `dashboard:read` | Every country (active and hidden) with its full configuration, plus `currencies` (known currencies used to pre-fill the form). The initial countries and charges are shown while nothing is saved (`saved: false`); example delivery days until they are saved (`deliveryDaysSaved: false`). |
| `POST /api/admin/settings/shipping/countries` | `settings:write` | Adds a country (body below). `409 COUNTRY_EXISTS` if the code is already listed. |
| `PATCH /api/admin/settings/shipping/countries/:code` | `settings:write` | Replaces a country's configuration (same body without `countryCode`; the code is fixed). `404` if not listed. |
| `DELETE /api/admin/settings/shipping/countries/:code` | `settings:write` | Removes the country. Its customers are moved to the default country on their next visit. |
| `GET /api/admin/settings/:key` | `dashboard:read` | The stored setting. |
| `PUT /api/admin/settings/:key` | `settings:write` (admin role only) | Body `{ "value": … }`, validated against the key's schema (used for the free-shipping quantity). |

Add / edit body:

```json
{ "countryCode": "KW", "name": { "en": "Kuwait", "ar": "الكويت" }, "dialCode": "+965",
  "currency": "KWD", "currencySymbol": "KD", "exchangeRate": 0.0844, "currencyDecimals": 3,
  "fee": 2.5, "deliveryDays": { "min": 3, "max": 6 }, "isActive": true }
```

All answers of the add / edit / delete endpoints are the updated admin view (same as `GET /api/admin/settings/shipping`). The first add / edit / delete on a store that never saved the setting saves the initial countries with it.

**Validation (server):**

- `countryCode`: 2-letter ISO code, unique in the list. The flag is derived from it (`flag-icons` code).
- `name.en` required (≤ 60); `name.ar` optional, Arabic characters only.
- `currency`: 3-letter ISO 4217 code (any currency, not only the known ones). `currencySymbol` 1–8 characters. `exchangeRate` > 0 = units of the currency per **1 QAR** (catalog prices are in QAR); QAR must be `1`. `currencyDecimals` 0–3.
- Countries sharing a currency must use the same rate, symbol and decimals (`409 CURRENCY_CONFLICT`), so one currency never has two prices.
- `fee`: non-negative, up to 2 decimals, in the country's own currency. `deliveryDays: { min, max }`, whole numbers from 1 to 60 with `min ≤ max`.
- At least one country must stay active (`409 LAST_ACTIVE_COUNTRY`).
- Hidden countries (`isActive: false`) stay saved but are not offered on the storefront and cannot be shipped to (`SHIPPING_UNAVAILABLE`).
- Rates saved before countries were configurable (`{ countryCode, currency, fee, deliveryDays }`) stay valid: name, dial code, symbol, rate and decimals are filled in for QA, IN, SA, OM and AE.

**Free shipping (quantity rule):** with 1–2 units in the whole cart (all lines added up), the delivery country's charge applies. From `freeShippingMinQuantity` units (default 3) shipping is free.

## Cart pricing: `POST /api/checkout/quote`

Body: `{ "items": [{ "productId", "size", "quantity", "version"?: "stadium"|"authentic", "addOn"?: "shorts"|"track", "nameNumber"?: { "name"?, "number"? }, "badgeIds"?: ["…"] }], "countryCode"?: "QA" }`.

**Badges (`badgeIds`):** jerseys only. Each ID must be one of the product's own badges (`badgeIds` of the product), active and with an image; text-only badges are product labels and cannot be bought. Each badge is priced from its saved record and added to `itemPrice`. Otherwise the line fails with `OPTION_UNAVAILABLE`.

With `countryCode` (the delivery country), the answer also includes `shipping`, calculated from the saved settings:
- `{ ok: true, shipping: { countryCode, currency, fee, standardFee, freeShipping, totalQuantity, freeShippingMinQuantity, deliveryDays } }` (`deliveryDays` is `{ min, max }` or `null`), with the fee in that country's currency. `totalQuantity` counts the units of every line that can be bought. Or:
- `{ ok: false, code: "SHIPPING_UNAVAILABLE" }`.

**There is no price field.** Unknown fields, such as a `price`, are rejected with `400`. Every price is read from the stored product.

Each line returns either:
- `{ ok: true, itemPrice, lineTotal, options: [{ code, label, price }], badges: [{ id, type, name: { en, ar }, price }], version, addOn }`, or
- `{ ok: false, code, message }`, where `code` is `OPTION_UNAVAILABLE`, `SIZE_UNAVAILABLE` or `PRODUCT_UNAVAILABLE`.

The response also includes `subtotal`. The storefront cart re-prices its lines with this endpoint, and an order API must use the same pricing (`priceCartLine` in `services/pricing.service.ts`).

---

## Checkout coupons and storefront orders

The checkout's Order Summary offers the active coupon promotions (Admin › Coupons). The server does all the coupon maths, using the saved coupon and the prices stored in MongoDB. Discounts or prices sent by a browser are refused.

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `POST` | `/api/checkout/coupons` | guest or customer (CSRF when signed in) | Body `{ items }` (the cart's choices, like `/checkout/quote`). Returns each active promotion with `status`, `eligibleSubtotal`, `discount` and `shortfall`. Coupons the signed-in customer has already used are left out. Optional `code`: a coupon applied by typing it is included too (`viaCode: true`), so its discount follows the cart. |
| `POST` | `/api/checkout/coupons/apply` | guest or customer (CSRF when signed in) | Body `{ items, code }`. Checks a typed coupon code (case and surrounding spaces ignored) against this cart and returns the coupon with its `discount`, or an error below. The checkout's "Enter coupon code" field uses it. |
| `POST` | `/api/checkout/orders` | guest or customer (CSRF when signed in) | Places the order (strict body: `contact`, `shippingAddress`, `items`, optional `couponId` **or** `couponCode` (one coupon per order; both → 400), `paymentMethod: card \| apple_pay`, optional `displayCurrency`). Returns `{ orderNumber, subtotal, discount { amount, couponId, couponName }, shippingFee, total, currency, paymentStatus: "pending" }`. The saved order also keeps `discount.couponCode` when the coupon has a code. |
| `PATCH` | `/api/admin/orders/:orderNumber/payment` | `orders:write` | `{ paymentStatus: "paid" \| "failed" \| "cancelled" }` for a pending payment. "Paid" redeems the order's coupon; the others release it. This is how payments are confirmed until a payment gateway is integrated (Admin › Orders › order › Record payment). |

Coupon `status` values:
- `available`
- `below_minimum` (with `shortfall`)
- `no_eligible_items`
- `pending_order` (held by this customer's unpaid order)
- `sign_in_required` (guests)
- `fully_used` (global `usageLimit` reached)

**Eligibility and discount:**
- Only cart lines of the coupon's product types count, and only its category's lines when it has one.
- Their subtotal, before shipping, must reach `minSubtotal`.
- A percentage applies to those lines only (capped by `maxDiscount` if set).
- A flat amount applies once the minimum is reached and never exceeds those lines.
- Shipping is added after the discount.

**One coupon per order, one use per customer.** Using a coupon needs a signed-in customer; a guest gets 401 `COUPON_SIGN_IN_REQUIRED`. Each use is a `couponredemptions` record: `couponId`, `userId`, `orderId`, `orderNumber`, `discountAmount`, `status`, `reservedAt` / `redeemedAt` / `releasedAt`, and `releaseReason`.

| Status | When | Coupon |
| --- | --- | --- |
| `reserved` | Written in the same transaction as the order | Held while the order is unpaid |
| `redeemed` | When the payment is confirmed | Used up; `Coupon.usedCount` + 1 |
| `released` | Order cancelled, payment failed or cancelled, or unpaid after `COUPON_HOLD_MINUTES` (60) | Usable again |

The unique partial index `coupon_customer_unique` (`couponId` + `userId` where `holdsCoupon: true`) makes simultaneous attempts fail atomically.

**Coupon codes.** Admin › Coupons › "Coupon Code (optional)" gives a promotion a code (letters, numbers, `-` or `_`, 3–40 characters, stored upper-case, unique; 409 `DUPLICATE_KEY` when another coupon has it). A promotion without a code is offered in the dropdown only. Older code-only coupons (no name or image) can be applied by code and count every product. The dropdown, the code field and the order all use the same checks.

Errors carry `details.field: "couponId"`, or `"couponCode"` for a typed code. Each `message` is the customer-facing English text:

| Status | Code | Meaning |
| --- | --- | --- |
| 404 | `COUPON_NOT_FOUND` | No coupon has this code ("Invalid coupon code. Please check and try again.") |
| 422 | `COUPON_UNAVAILABLE` | The coded coupon is inactive, expired, not started or fully used ("This coupon is no longer available.") |
| 401 | `COUPON_SIGN_IN_REQUIRED` | A guest sent a real code |
| 422 | `COUPON_INVALID` | `couponId` unknown, inactive, expired or fully used |
| 422 | `COUPON_NOT_ELIGIBLE` | Includes `reason`, `shortfall` and `eligibleSubtotal` |
| 409 | `COUPON_ALREADY_USED` | This customer already used the coupon |
| 409 | `COUPON_PENDING_ORDER` | An unpaid order of this customer holds the coupon |

Run `npm run db:indexes` after deploying. The server also creates the redemption indexes on its first coupon order.

## Manual orders and payment links (Admin › Orders)

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/admin/orders` | `orders:read` | Newest first (up to 500), including `paymentStatus` and `paymentLink` (`url`, `status`, `createdAt`, `expiresAt`). |
| `GET` | `/api/admin/orders/:orderNumber` | `orders:read` | One order. |
| `POST` | `/api/admin/orders` | `orders:write` | Creates a Manual Order. Admin session + CSRF header. |
| `GET` | `/api/payments/links/:token` | public | What the customer's payment page (`/pay/:token`) shows: order number, items and amounts only — no address, email or phone. |

`POST /api/admin/orders` body (strict — unknown fields such as a `price` are refused with 400):

```json
{
  "contact": { "email": "customer@example.com" },
  "shippingAddress": { "fullName": "…", "phone": { "dialCode": "+974", "number": "55123456" }, "countryCode": "QA", "region": "Doha", "city": "Doha", "street": "…", "postalCode": "12345" },
  "items": [{ "productId": "…", "size": "M", "quantity": 2, "version": "authentic", "addOns": ["shorts", "track"], "badgeIds": ["…"] }],
  "couponCode": "OPTIONAL",
  "paymentMethod": "cash_on_delivery | card | apple_pay | payment_link",
  "notes": "optional"
}
```

- Every amount is computed on the server from MongoDB: product price, Authentic, Shorts and Track (only when enabled on the product), badges (assigned to the jersey, active, with an image), shipping from the saved Shipping & Delivery charge for the country (converted to QAR, free from the saved quantity) and the coupon (Coupon collection). A refused line answers 422 with `details.index`; a refused coupon answers 422 `COUPON_INVALID` with `details.field: "couponCode"`; no saved shipping charge answers 422 `SHIPPING_UNAVAILABLE`.
- Orders are saved with `source: "admin_manual"`, `paymentStatus: "pending"` and every option and badge snapshot with its price.
- `payment_link`: a random 192-bit token creates `paymentLink.url` = `<first FRONTEND_URL>/pay/<token>`, valid for 7 days, and a `Payment` record (`provider: "payment_link"`, `status: "pending"`). **No payment gateway is integrated yet**: generating or opening a link never marks the order paid. When a gateway is added, its verified confirmation should set the Payment to `succeeded`, the order to `paymentStatus: "paid"` and the link to `paid`.
- New index: `payment_link_token_unique` on `orders` — run `npm run db:indexes` after deploying.

## Transactions

Deleting a product and removing it from every wishlist happen in one MongoDB transaction.

Transactions need a replica set. MongoDB Atlas always is one. On a standalone local MongoDB:
- **Development:** the writes run without a transaction, and the server logs a warning.
- **Production:** the request is refused.

## Postman

- `postman/S90-Sport-Products.postman_collection.json` has 93 requests and 175 assertions in six folders: create & validation, images, update & availability, storefront, authorization, delete.
- It needs the `S90 SPORT – Local` environment with:
  - `adminEmail`, `adminPassword`, `staffEmail`, `staffPassword`;
  - `jerseyCategoryId`, `jerseyCategorySlug`, `shoeCategoryId`, `badgeId`. Create these records first (Admin › Categories and Admin › Badges).
- Run it from the `postman/` folder; the image fixtures are in `postman/fixtures/`.
  It creates its own products (names include a run ID) and deletes them all at the end.
  With a real Cloudinary account it uploads, and then deletes, a few 8×8 pixel test images.
- `postman/results/products-run-2026-12-01.txt` is the latest run: 93/93 requests, 175/175 assertions.

```bash
cd postman
npx newman run S90-Sport-Products.postman_collection.json -e S90-Sport-Local.postman_environment.json --working-dir .
```
