# S90 SPORT — Backend API

Node.js + Express + TypeScript API for the S90 SPORT store, backed by MongoDB
Atlas (Mongoose) and validated with Zod.

**Status: Step 2 — database schemas.** Foundation (configuration, database
connection, security middleware, error handling, health check) plus the
Mongoose models, TypeScript types and request validation for all collections.
API endpoints, authentication, payments and image uploads are not implemented yet.

## Requirements

- Node.js **20.12 or newer** (developed on Node 22)
- npm
- A MongoDB database: **MongoDB Atlas** (recommended) or a local MongoDB for development

## Local setup

```bash
cd s90ecom-backend
npm install
cp .env.example .env        # Windows: copy .env.example .env
```

Edit `.env` (see [Environment variables](#environment-variables)), then:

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
| `JWT_SECRET` | **yes in production** | Secret for signing auth tokens (min. 32 characters). Not used until authentication is built |
| `CLOUDINARY_CLOUD_NAME` | no | Cloudinary account (images). Set all three or none. Not used yet |
| `CLOUDINARY_API_KEY` | no | 〃 |
| `CLOUDINARY_API_SECRET` | no | 〃 |

Generate a JWT secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

`.env` is git-ignored. Never commit real credentials; only `.env.example` (names, no values) is tracked.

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
│   ├── models/               # 12 Mongoose models + shared sub-schemas and JSON plugin
│   ├── validation/           # Zod request schemas (products, catalog, accounts, orders, settings)
│   ├── types/                # enums, document types, request/response DTOs
│   ├── scripts/syncIndexes.ts# npm run db:indexes
│   ├── middleware/
│   │   ├── requestId.ts      # X-Request-Id on every request/response
│   │   ├── notFound.ts       # JSON 404 for unknown routes
│   │   └── errorHandler.ts   # central error handler (one JSON error shape)
│   ├── routes/
│   │   ├── index.ts          # /api router (feature routers are added here)
│   │   └── health.routes.ts  # GET /api/health
│   └── utils/
│       ├── AppError.ts       # expected, client-facing errors
│       └── logger.ts         # minimal application logger
├── .env.example              # variable names (no values)
├── tsconfig.json             # strict TypeScript (NodeNext ESM)
├── tsconfig.build.json       # production build
└── package.json
```

## Data model

Twelve collections (`src/models`), no seed data:

| Model | Purpose | Key relations / rules |
|---|---|---|
| Product | Jerseys and shoes | `categoryIds` → Category, `badgeIds` → Badge; unique `slug`, `sku`, variant `sku`; sizes per type; unlimited stock (`variants[].isAvailable` only) |
| Category | One collection for jerseys and shoes (the storefront's "collections") | optional `parentId` → Category; unique `slug`; unique name per type (case-insensitive) |
| Badge | Normal badges and sponsor badges (`type`) | sponsor badges need a logo |
| Banner | Hero and sub banners (`kind` + `placement`) | optional `categoryId` → Category, or `link` |
| User | Customers, staff, admins (`roles`) | Argon2id/bcrypt `passwordHash` only (plaintext rejected), never selected or serialised |
| Address | Saved delivery addresses | `userId` → User; one default per user |
| Wishlist | One per user | `items[].productId` → Product |
| Order | Orders with item **snapshots** (prices, options, badges at purchase) | optional `userId` (guest checkout); totals validated; sequential `orderNumber` |
| Payment | Payment attempts (future-ready, no gateway yet) | `orderId` → Order; unique provider reference |
| Coupon | Percentage / fixed discounts | unique upper-case `code` |
| Setting | Store configuration by key (shipping, currency, jersey options, countries) | value validated per key |
| Counter | Atomic sequences | `nextOrderNumber()` → `S90-100001`, `S90-100002`… |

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
  (credentials allowed for future cookie-based auth), JSON bodies limited to 1 MB.
- **Logging**: concise request logs in development, Apache combined format (with request ID) in production.
- **Shutdown**: on `SIGINT`/`SIGTERM` the server stops accepting requests, finishes in-flight ones,
  closes the MongoDB connection and exits (forced after 10 s).
- **Indexes**: Mongoose builds schema indexes automatically in development only; in production run `npm run db:indexes`.
- **Duplicates**: unique-index violations return `409 DUPLICATE_KEY` with the conflicting fields.
- **Money**: QAR amounts stored as numbers with at most 2 decimals (`src/utils/money.ts`).

## Not included yet

Authentication (JWT secret is already validated for production), API endpoints for products, categories,
badges, banners, orders and customers, the order pricing service, Cloudinary uploads, payment integration,
rate limiting and automated tests.
These are planned as the next steps.
