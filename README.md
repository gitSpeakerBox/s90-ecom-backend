# S90 Stores — Backend API

Node.js + Express + TypeScript API for S90 Stores, backed by MongoDB
Atlas (Mongoose) and validated with Zod.

**Status: Step 4 — product management.** Foundation (configuration, database
connection, security middleware, error handling, health check), the Mongoose
models, TypeScript types and request validation for all collections,
cookie-based authentication for customers, staff and admins
(**[docs/AUTH-API.md](docs/AUTH-API.md)**), and the product API with Cloudinary
image uploads (**[docs/PRODUCTS-API.md](docs/PRODUCTS-API.md)**). Category, badge,
banner, order and customer endpoints and payments are not implemented yet.

## Requirements

- Node.js **20.12 or newer** (developed on Node 22)
- npm
- A MongoDB database: **MongoDB Atlas** (recommended) or a local MongoDB for development

## Local setup

```bash
cd s90ecom-backend
npm install
```

Configuration lives in the existing `s90ecom-backend/.env` file (git-ignored). Edit it
directly (see [Environment variables](#environment-variables)); no other env files are used. Then:

```bash
npm run dev                 # starts http://localhost:4000 with auto-reload
```

Check it:

```bash
curl http://localhost:4000/api/health
```

```json
{
  "status": "ok",
  "service": "s90-sport-api",
  "version": "0.1.0",
  "environment": "development",
  "timestamp": "2026-12-01T06:29:57.279Z",
  "uptimeSeconds": 12,
  "database": { "status": "connected", "latencyMs": 7 }
}
```

`GET /api/health` returns **200** when the database answers a ping and **503**
(`"status": "degraded"`) when it does not.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server (tsx watch: TypeScript, auto-restart on changes) |
| `npm run typecheck` | Type-check without emitting files |
| `npm run build` | Clean `dist/` and compile TypeScript to JavaScript |
| `npm start` | Run the compiled server (`dist/server.js`); use after `npm run build` |
| `npm run db:indexes` | Create / update all database indexes (compiled build). Run once per environment and after index changes |
| `npm run db:indexes:dev` | Same, from the TypeScript sources |
| `npm run admin:create` | Create an Admin dashboard account (interactive, or via environment variables; `-- --role staff`, `-- --promote`). See [docs/AUTH-API.md](docs/AUTH-API.md#creating-admin-accounts) |
| `npm run admin:create:dev` | Same, from the TypeScript sources |

Production: `npm ci && npm run build && NODE_ENV=production npm start`.

## Environment variables

Configuration is validated at start-up (`src/config/env.ts`). If anything is
missing or invalid the server prints every problem and exits — it never starts
half-configured. Values set in the real environment (e.g. by your hosting
platform) take precedence over `.env`.

| Variable | Required | Description |
|---|---|---|
| `NODE_ENV` | no (default `development`) | `development`, `test` or `production` |
| `PORT` | no (default `4000`) | HTTP port |
| `MONGODB_URI` | **yes** | MongoDB connection string (`mongodb+srv://…` for Atlas). Include the database name, e.g. `/s90sport` |
| `FRONTEND_URL` | **yes** | Allowed browser origin(s) for CORS, comma-separated, no trailing slash, e.g. `http://localhost:5173,https://s90sport.com` |
| `COOKIE_SAMESITE` | no (default `strict`) | SameSite of the session cookies: `strict`, `lax`, or `none` (only if the frontend is on a different site; requires HTTPS) |
| `COOKIE_SECURE` | no (default `true` in production) | Secure flag of the session cookies; cannot be `false` in production |
| `TRUST_PROXY` | no (default `0`) | Number of reverse proxies / load balancers in front of the API (correct client IPs for rate limiting) |
| `CLOUDINARY_CLOUD_NAME` | for image uploads | Cloudinary account (Dashboard → API Keys). Set all three or none; without them image endpoints answer 503 |
| `CLOUDINARY_API_KEY` | 〃 | 〃 |
| `CLOUDINARY_API_SECRET` | 〃 | 〃 — server-side only, never sent to the browser |
| `CLOUDINARY_FOLDER` | no (default `s90sport`) | Media-library folder; product images go to `<folder>/products` |
| `FIREBASE_PROJECT_ID` | for Google / phone sign-in | Firebase project whose ID tokens are accepted (public value, must match the frontend's `VITE_FIREBASE_PROJECT_ID`). Unset: those sign-ins answer 503 |
| `FIREBASE_AUTH_EMULATOR_HOST` | no (development only) | `host:port` of the Firebase Auth emulator; requires `FIREBASE_PROJECT_ID`; refused in production |

Authentication uses server-side sessions (random tokens, stored hashed), so no signing secret is needed.
`JWT_SECRET` from earlier versions is no longer used and can be removed from `.env` if present.

`.env` is git-ignored. Never commit real credentials; the table above is the reference list of variable names.

## MongoDB Atlas setup

1. Create a project and a cluster at <https://cloud.mongodb.com>.
2. **Database Access** → add a database user with a strong password (role: *Read and write to any database*, or scoped to the S90 database).
3. **Network Access** → add the IP address(es) of your machine and of the server that will host the API.
   (Avoid `0.0.0.0/0` in production.)
4. **Database → Connect → Drivers** → copy the `mongodb+srv://` connection string, insert the user's password,
   and add the database name before the `?`, for example:
   `mongodb+srv://s90api:<password>@cluster0.xxxxx.mongodb.net/s90sport?retryWrites=true&w=majority`
5. Put it in `.env` as `MONGODB_URI` and run `npm run dev`. The log shows
   `MongoDB connected (mongodb+srv://cluster0.xxxxx.mongodb.net/s90sport, database "s90sport")` — credentials are never logged.

For local development without Atlas you can use a local MongoDB:
`MONGODB_URI=mongodb://127.0.0.1:27017/s90sport`.

## Project structure

```
s90ecom-backend/
├── src/
│   ├── server.ts             # entry: validate config → connect MongoDB → start HTTP; graceful shutdown
│   ├── app.ts                # Express app: request ID, helmet, CORS, JSON, logging, routes, errors
│   ├── config/env.ts         # centralized, Zod-validated environment configuration
│   ├── db/mongoose.ts        # reusable MongoDB connection (connect, status, ping, disconnect)
│   ├── db/transaction.ts     # runInTransaction (replica set / Atlas)
│   ├── auth/                 # passwords (Argon2id), session tokens, cookies, account rules
│   ├── services/             # product.service.ts (catalogue + admin), imageStorage.ts (Cloudinary)
│   ├── models/               # 13 Mongoose models + shared sub-schemas and JSON plugin
│   ├── validation/           # Zod request schemas (products, catalog, accounts, orders, settings)
│   ├── types/                # enums, document types, request/response DTOs
│   ├── scripts/              # syncIndexes.ts (db:indexes), createAdmin.ts (admin:create)
│   ├── middleware/
│   │   ├── requestId.ts      # X-Request-Id on every request/response
│   │   ├── notFound.ts       # JSON 404 for unknown routes
│   │   ├── errorHandler.ts   # central error handler (one JSON error shape)
│   │   ├── auth.ts           # requireSession, requireCsrf, requirePermission
│   │   ├── originCheck.ts    # rejects state-changing requests from other origins
│   │   ├── rateLimit.ts      # login / register / refresh limits
│   │   └── upload.ts         # multipart image parsing (memory, size/count limits)
│   ├── routes/
│   │   ├── index.ts          # /api router (feature routers are added here)
│   │   ├── health.routes.ts  # GET /api/health
│   │   ├── auth.routes.ts    # /api/auth and /api/admin/auth
│   │   ├── products.routes.ts# /api/products (public catalogue)
│   │   └── admin/            # /api/admin (everything after /auth requires an admin session), products.routes.ts
│   └── utils/
│       ├── AppError.ts       # expected, client-facing errors
│       └── logger.ts         # minimal application logger
├── docs/                     # AUTH-API.md, PRODUCTS-API.md
├── postman/                  # Postman collections, environment template, image fixtures, latest runs
├── .env                      # local configuration (git-ignored)
├── tsconfig.json             # strict TypeScript (NodeNext ESM)
├── tsconfig.build.json       # production build
└── package.json
```

## Data model

Thirteen collections (`src/models`), no seed data:

| Model | Purpose | Key relations / rules |
|---|---|---|
| Product | Jerseys and shoes | `categoryIds` → Category, `badgeIds` → Badge; unique `slug`, `sku`, variant `sku`; sizes per type; unlimited stock (`variants[].isAvailable` only) |
| Category | One collection for jerseys and shoes (the storefront's "collections") | optional `parentId` → Category; unique `slug`; unique name per type (case-insensitive) |
| Badge | Normal badges and sponsor badges (`type`) | sponsor badges need a logo |
| Banner | Hero and sub banners (`kind` + `placement`) | optional `categoryId` → Category, or `link` |
| Reel | Product page media row: images and videos by product category (Admin › Reels Management; `GET /api/reels?category=`, `/api/admin/reels`) | `category` = a product type (`jersey` / `shoe` / `clothes`, as `Product.type`); image / video in Cloudinary |
| User | Customers, staff, admins (`roles`) | Argon2id/bcrypt `passwordHash` only (plaintext rejected), never selected or serialised; failed-login counter and temporary lock |
| Session | Signed-in browsers (storefront or Admin) | `userId` → User; SHA-256 `tokenHash` only; deleted automatically after expiry (TTL index) |
| Address | Saved delivery addresses | `userId` → User; one default per user |
| Wishlist | One per user | `items[].productId` → Product |
| Order | Orders with item **snapshots** (prices, options, badges at purchase) | optional `userId` (guest checkout); totals validated; sequential `orderNumber` |
| Payment | Payment attempts (future-ready, no gateway yet) | `orderId` → Order; unique provider reference |
| Coupon | Percentage / fixed discounts | unique upper-case `code` |
| Setting | Store configuration by key (shipping, currency, jersey options, countries, international access) | value validated per key |
| Counter | Atomic sequences | `nextOrderNumber(country)` → one counter per delivery country: `QA000201`, `QA000202`…, `AE000201`… (older `S90-100001` numbers stay valid) |

Types: `src/types/enums.ts` (allowed values), `src/types/documents.ts` (stored shapes),
`src/validation/*` (Zod request schemas), `src/types/dto/requests.ts` (types inferred from them)
and `src/types/dto/responses.ts` (API output, derived from the document types).
Checkout requests never contain prices — the server prices every order line.

## Conventions

- **Errors**: throw `AppError` (or let Zod/Mongoose errors bubble up). Every error response has the shape
  `{ "error": { "code", "message", "details"? }, "requestId" }`. Unexpected errors return
  `500 INTERNAL_ERROR`; their details are hidden in production and logged with the request ID.
- **Request IDs**: each request gets an `X-Request-Id` (a well-formed incoming one from a proxy is reused);
  it appears in request logs and error responses.
- **Security**: helmet security headers, `X-Powered-By` disabled, CORS restricted to `FRONTEND_URL`
  (with credentials), JSON bodies limited to 1 MB, state-changing requests from other origins rejected.
- **Authentication**: HttpOnly session cookies + `X-CSRF-Token` header; protect routes with
  `auth.requireSession('customer' | 'admin')`, `auth.requireCsrf` and `auth.requirePermission(...)`.
  Never read roles from the request. Details: [docs/AUTH-API.md](docs/AUTH-API.md).
- **Logging**: concise request logs in development, Apache combined format (with request ID) in production.
- **Shutdown**: on `SIGINT`/`SIGTERM` the server stops accepting requests, finishes in-flight ones,
  closes the MongoDB connection and exits (forced after 10 s).
- **Indexes**: Mongoose builds schema indexes automatically in development only; in production run `npm run db:indexes`.
- **Duplicates**: unique-index violations return `409 DUPLICATE_KEY` with the conflicting fields.
- **Money**: QAR amounts stored as numbers with at most 2 decimals (`src/utils/money.ts`).
- **PATCH bodies**: build update schemas with `partialUpdate()` (no defaults), so fields that are not sent keep their values.
- **Transactions**: wrap writes that must succeed together in `runInTransaction()`. Atlas supports them; a standalone
  local MongoDB runs them without a transaction in development (warning) and refuses in production.
- **Images**: only through `ImageStorage` (Cloudinary); MongoDB stores URL + public ID, never file data.

## Not included yet

API endpoints for categories, badges, banners, checkout/orders (customers can already read their own orders: `/api/account/orders`) and Admin customer management, storefront filter facets,
the order pricing service, password reset / email verification (needs an email service), Google and phone sign-in,
Cloudinary uploads, payment integration, a shared rate-limit store for multiple API instances, and an automated test suite in the repository.
These are planned as the next steps.
