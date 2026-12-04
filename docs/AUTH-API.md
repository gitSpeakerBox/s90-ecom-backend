# S90 SPORT — Authentication API

Base URL (local): `http://localhost:4000`. All bodies are JSON (`Content-Type: application/json`).

## How it works

- **Server-side sessions in HttpOnly cookies.** Signing in sets a cookie with a random 256-bit token. The browser
  sends it automatically; JavaScript cannot read it. The database stores only the token's SHA-256 hash.
- **Two separate sessions:**

  | | Storefront (`/api/auth`) | Admin (`/api/admin/auth`) |
  |---|---|---|
  | Cookie | `s90_sid`, path `/api` | `s90_admin_sid`, path `/api/admin` |
  | Who can sign in | any active account | active accounts with role `staff` or `admin` |
  | Idle timeout | 7 days | 2 hours |
  | Absolute lifetime | 30 days | 12 hours |

  In production the names get the `__Secure-` prefix and the `Secure` flag. Both cookies are `HttpOnly` and
  `SameSite=Strict` by default (`COOKIE_SAMESITE`).
- **CSRF protection:**
  - Every sign-in, register, `me` and refresh response includes a `csrfToken`. Send it as the
    **`X-CSRF-Token`** header on every POST/PUT/PATCH/DELETE made with a session. Missing or wrong → `403 CSRF_TOKEN_INVALID`.
  - Keep it in memory; after a page reload get it again from `GET …/me`.
  - In addition, any state-changing request whose `Origin` (or `Referer`) is not in `FRONTEND_URL` is
    rejected with `403 ORIGIN_NOT_ALLOWED`.
- **Each request re-checks the account in the database.** A blocked account, a removed role or a deleted user
  takes effect on the next request. Staff/admin sessions of a blocked account are ended; a blocked customer's
  storefront sessions give no access but are kept (every request answers `403 ACCOUNT_BLOCKED`, so the storefront
  keeps showing the blocked-account page) and are deleted when the account is unblocked. Roles and permissions are never taken
  from the request.
- **Passwords:**
  - Hashed with Argon2id (19 MiB, t=2, p=1) and never returned.
  - Customers need 8+ characters with at least one letter and one number (the same rule the storefront forms show).
  - Staff and admins need 12+ characters.
- **Brute-force protection:**

  | Limit | Storefront login | Admin login |
  |---|---|---|
  | Failed attempts per IP + email | 5 per 15 min | 5 per 15 min |
  | Failed attempts per IP | 30 per 15 min | 15 per 15 min |
  | Registrations per IP | 10 per hour | — |
  | Refreshes per IP | 30 per minute | 30 per minute |

  Exceeding a limit returns `429 TOO_MANY_REQUESTS` with `RateLimit` and `Retry-After` headers.

  Separately, 10 consecutive wrong passwords from any IP lock the account for 15 minutes (`429 ACCOUNT_LOCKED`).

### Frontend usage

```ts
// Every call: send cookies.
const res = await fetch(`${API}/api/auth/login`, {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password }),
})
const { data } = await res.json()      // data.user, data.csrfToken
// Later changes:
fetch(`${API}/api/auth/logout`, { method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': data.csrfToken } })
```

## Response shapes

Success: `{ "data": … }`. Error: `{ "error": { "code", "message", "details"? }, "requestId" }`.

**Session payload** (`AuthSessionResponse`):

```json
{
  "data": {
    "user": { "id": "6b0e…", "firstName": "Sara", "lastName": "Ali", "email": "sara@example.com",
              "phone": { "dialCode": "+974", "number": "55123456", "e164": "+97455123456" }, "roles": ["customer"] },
    "csrfToken": "Qm9…",
    "expiresAt": "2026-12-08T07:10:00.000Z",
    "absoluteExpiresAt": "2026-12-31T07:10:00.000Z"
  }
}
```

The Admin endpoints add `"permissions": ["dashboard:read", "products:read", …]` (`AdminSessionResponse`).
Auth responses are sent with `Cache-Control: no-store`.

## Storefront endpoints

### `POST /api/auth/register`

Creates a **customer** account and signs it in. Role or status fields in the body are ignored.

| Field | Rules |
|---|---|
| `firstName` | required, 1–80 |
| `lastName` | optional, ≤ 80 |
| `email` | required, valid; stored lower-case; unique |
| `phone` | optional `{ "dialCode": "+974", "number": "5512 3456" }`; unique |
| `password` | 8–128 characters, at least one letter and one number |

| Status | Meaning |
|---|---|
| `201` | Created; session cookie set; session payload |
| `400 VALIDATION_ERROR` | `details: [{ path, message }]` for every invalid field |
| `409 EMAIL_TAKEN` / `PHONE_TAKEN` | Already registered |
| `429 TOO_MANY_REQUESTS` | Registration limit |

### `POST /api/auth/login`

Body: `{ "email", "password" }`.

| Status | Meaning |
|---|---|
| `200` | Session cookie set (always a new token); session payload |
| `400 VALIDATION_ERROR` | Malformed body |
| `401 INVALID_CREDENTIALS` | Wrong email **or** password (same answer for both) |
| `403 ACCOUNT_BLOCKED` | Correct password, but the account is blocked |
| `429 ACCOUNT_LOCKED` / `TOO_MANY_REQUESTS` | Lockout / rate limit |

### `POST /api/auth/logout`

Header `X-CSRF-Token` (when a session exists). Ends the session and clears the cookie.

| Status | Meaning |
|---|---|
| `204` | Signed out (also when there was no session) |
| `403 CSRF_TOKEN_INVALID` | A session exists, but the header is missing or wrong |

### `GET /api/auth/me`

| Status | Meaning |
|---|---|
| `200` | Session payload (use it to restore the user and the CSRF token after a reload) |
| `401 UNAUTHENTICATED` | No session, or it expired |
| `403 ACCOUNT_BLOCKED` | Blocked since signing in (the session gives no access) |

### `POST /api/auth/refresh`

Header `X-CSRF-Token`. Replaces the session token: a new cookie and a new `csrfToken`, and the old token stops
working. The idle timeout restarts, but the absolute lifetime is never extended. Sessions in use are also kept
alive automatically, so the frontend only needs this after sensitive actions or to rotate tokens.

| Status | Meaning |
|---|---|
| `200` | Session payload with the new `csrfToken` |
| `401` / `403` | As for `me`, plus `403 CSRF_TOKEN_INVALID` |
| `409 SESSION_CHANGED` | Another tab refreshed at the same moment; call `me` again |

## Customer account data

Every `/api/account/*` route needs a storefront session. The customer is identified **only** by the session cookie:
- IDs in the URL or query (such as `?userId=`) are ignored;
- another customer's order answers `404`, exactly like a missing one;
- a blocked account is refused (`403 ACCOUNT_BLOCKED`).

Responses are sent with `Cache-Control: no-store`.

| Method & path | Response |
|---|---|
| `GET /api/account/orders?page=1&limit=20` | `{ data: Order[], pagination }`, newest first; `limit` at most 50 |
| `GET /api/account/orders/:orderNumber` | `{ data: Order }`, or `404 ORDER_NOT_FOUND` |

Each order carries its number, status and status dates, payment method and status, contact, shipping address, item snapshots
(name, image, size, quantity, options, badges, line total) and totals. Internal notes and staff IDs are never included.

## Storefront integration (frontend)

- Every request is sent with `credentials: 'include'` through `src/shared/api/client.ts`.
  The session cookie is HttpOnly; nothing about the session is stored in localStorage.
- **On page load** the app calls `GET /api/auth/me` to restore the session and its CSRF token, which is kept in memory only.
  Protected routes wait for this check.
- **Ending the session:** a `401` from any customer request signs the user out. `403 ACCOUNT_BLOCKED` (from any
  customer request, including `me`) signs the user out and shows the blocked-account page (`/account-blocked`) on
  every route. The session is also re-checked when the tab becomes visible again and on navigation.
- **Error messages:** API errors are shown with English and Arabic messages per error code (`auth.errors.api.*` in the locales).
- **Not available yet:** phone OTP, Google sign-in and password reset remain disabled until approved and configured.

## Admin endpoints

### `POST /api/admin/auth/login`

Body: `{ "email", "password" }`. Same responses as the storefront login, plus:

| Status | Meaning |
|---|---|
| `403 ADMIN_ACCESS_DENIED` | Correct password, but the account has no `staff`/`admin` role |

### `POST /api/admin/auth/logout`, `GET /api/admin/auth/me`, `POST /api/admin/auth/refresh`

These work like the storefront versions, with the admin cookie and the `permissions` list.
`me` returns `403 ADMIN_ACCESS_DENIED` if the role was removed since signing in.

### Every other `/api/admin/*` route

- Requires an admin session: otherwise `401 UNAUTHENTICATED`, even for paths that don't exist, so routes are not revealed.
- Changes also require `X-CSRF-Token`.
- Feature routes declare a permission: `403 FORBIDDEN` when the role lacks it.

| Permission | staff | admin |
|---|:-:|:-:|
| `dashboard:read`, `products:read`, `products:write`, `catalog:write`, `orders:read`, `orders:write`, `customers:read`, `coupons:write` | ✓ | ✓ |
| `settings:write`, `users:manage` | | ✓ |

## Creating admin accounts

Public registration can never create staff or admins. Use the server-side script:

```bash
npm run build
npm run admin:create                       # interactive: email, name, password (hidden, asked twice)
npm run admin:create -- --role staff       # staff account
npm run admin:create -- --promote          # give an existing account the admin role (password unchanged, sessions ended)
```

Non-interactive (e.g. a hosting shell): set `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_FIRST_NAME` and optionally
`ADMIN_LAST_NAME` **in the command's environment**. They are not read from `.env`, so the password is never stored in a file.
The script never prints the password. `admin:create:dev` runs it from the TypeScript sources.

## Admin › Users (`/api/admin/users`)

Accounts from the `users` collection (the one registration and sign-in use). Admin session + CSRF required.

| Method & path | Permission | Notes |
|---|---|---|
| `GET /api/admin/users?kind=customers` | `customers:read` | Customer accounts (role `customer`, no staff/admin role), newest first: `{ id, name, firstName, lastName?, email, phone, roles, status, signInMethods, createdAt, lastLoginAt }` |
| `GET /api/admin/users?kind=staff` | `customers:read` | Staff and admin accounts (read-only) |
| `PATCH /api/admin/users/:id/status` | `users:manage` (admin) | Body `{ "status": "active" | "blocked" }`. Customers only (`409 NOT_A_CUSTOMER` otherwise). Blocking applies to the next request; unblocking deletes the customer's sessions so they sign in again. |

## Error codes

| HTTP | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `INVALID_JSON` | Bad body |
| 401 | `UNAUTHENTICATED` | No, unknown or expired session |
| 401 | `INVALID_CREDENTIALS` | Wrong email or password |
| 403 | `ACCOUNT_BLOCKED` | Blocked account |
| 403 | `ADMIN_ACCESS_DENIED` | No staff/admin role |
| 403 | `FORBIDDEN` | Role lacks the permission |
| 403 | `CSRF_TOKEN_INVALID` | Missing or wrong `X-CSRF-Token` |
| 403 | `ORIGIN_NOT_ALLOWED` | Request from a non-allowed origin |
| 409 | `EMAIL_TAKEN`, `PHONE_TAKEN` | Registration conflict |
| 409 | `SESSION_CHANGED` | Concurrent refresh |
| 429 | `TOO_MANY_REQUESTS`, `ACCOUNT_LOCKED` | Rate limit / lockout |

## Postman

- `postman/S90-Sport-Auth.postman_collection.json` holds 41 requests and 96 assertions.
- `postman/S90-Sport-Local.postman_environment.json` is the environment, with blank credentials.
  Fill in the admin, staff and blocked-customer accounts there; don't commit real passwords.
- `postman/results/auth-run-2026-12-01.txt` is the latest run: 46 requests (including the rate-limit loop), 96/96 assertions passed.

CLI: `npx newman run postman/S90-Sport-Auth.postman_collection.json -e postman/S90-Sport-Local.postman_environment.json`.
