# S90 Stores — Authentication API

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
  | Failed Google / Apple / phone exchanges per IP | 30 per 15 min | — |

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

### `POST /api/auth/firebase` — Google, Apple and phone (SMS code) sign-in

Firebase only **proves the identity** in the browser (Google account, Apple ID, or a phone number confirmed with an SMS code).
The browser sends the Firebase ID token once; the server verifies it with the Firebase Admin SDK and starts the same
customer session as `login` (cookie, `csrfToken`, lifetimes). Firebase keeps no session of its own: the storefront uses
in-memory persistence and signs out of Firebase immediately after reading the token. Staff/admin sessions are never
created here.

Configuration: `FIREBASE_PROJECT_ID` (public; no service-account key is needed to verify tokens). Unset → `503`.
`FIREBASE_AUTH_EMULATOR_HOST` is for local testing with the Firebase Auth emulator only and is refused in production.

Body:

| Field | When |
|---|---|
| `idToken` | Always. Must be from this Firebase project, signed in with **Google**, **Apple** or **phone**, at most 10 minutes ago |
| `dialCode` | Phone sign-in (e.g. `+974`): splits the verified number into dial code + number for a new account |
| `firstName`, `lastName` | After `422 PROFILE_REQUIRED` (new phone account, or a Google / Apple account without a name). Ignored for existing accounts: their name is never replaced |
| `password` | After `409 LINK_PASSWORD_REQUIRED` (see below) |

Unknown fields (such as `roles`) are stripped. Follow-up requests resend the **same** `idToken`.

How the customer is found:

1. **Google:** the account already connected to this Google account ID (`providers[].providerUserId`), else the
   account with the same email (Google must report the email as verified, otherwise `403 GOOGLE_EMAIL_UNVERIFIED`),
   else a new customer with that email (`emailVerifiedAt` set, no password).
2. **Apple:** the account already connected to this Apple user ID (`providers[].providerUserId` with provider
   `apple`; the ID comes from the verified token's `firebase.identities["apple.com"]`, never from the request). Apple's
   email may be a private relay address (`…@privaterelay.appleid.com`): it is a valid, stored email and is never used to
   recognise a returning customer. An existing account with the same email is **never merged automatically**: the
   server answers `409 LINK_PASSWORD_REQUIRED` (`details.method: apple`) even when that email is verified, and links
   only after that account's password is sent; an account without a password gets `409 ACCOUNT_LINK_UNAVAILABLE`.
   Otherwise a new customer with Apple's email (`emailVerifiedAt` set when Apple verified it). Apple sends the name on
   the first authorization only, so a new account without a name gets `422 PROFILE_REQUIRED`; returning customers
   keep their stored name. No email at all → `422 APPLE_EMAIL_MISSING`. Setup: [APPLE-SIGN-IN.md](APPLE-SIGN-IN.md).
3. **Phone:** the account with this number (`phone.e164`), else a new customer with the number (`phoneVerifiedAt` set,
   no email or password; the name is required).
4. **Linking needs proof of ownership.** If the matched account's email / phone was never verified (for example it was
   typed in at registration), matching it proves nothing about who created that account, so the server answers
   `409 LINK_PASSWORD_REQUIRED` and only links after that account's password is sent (wrong passwords count towards
   the normal lockout). The account keeps its password; the email / phone is then marked verified, and the method is
   added to `providers` so later sign-ins need no password.
5. Accounts with a `staff` or `admin` role are refused (`403 SIGN_IN_METHOD_NOT_ALLOWED`): they sign in with email and
   password only. Blocked accounts get `403 ACCOUNT_BLOCKED`.
6. No duplicates: email, phone number, Google account ID and Apple user ID are unique; simultaneous first sign-ins end in one account.

| Status | Meaning |
|---|---|
| `200` / `201` | Signed in (`201`: new account); session cookie set; session payload |
| `400 VALIDATION_ERROR` | Malformed body, or `dialCode` not matching the verified number |
| `401 FIREBASE_TOKEN_INVALID` | Token invalid, expired, from another project or provider, or the sign-in is older than 10 minutes |
| `401 LINK_PASSWORD_INVALID` | Wrong password for the account being linked |
| `403 SIGN_IN_METHOD_NOT_ALLOWED` | Staff / admin account |
| `403 GOOGLE_EMAIL_UNVERIFIED` | Google did not verify the email address |
| `403 ACCOUNT_BLOCKED` | Blocked account |
| `409 LINK_PASSWORD_REQUIRED` | `details.method`: `google` / `apple` / `phone`. Resend with `password` |
| `409 ACCOUNT_LINK_UNAVAILABLE` | The email belongs to an account already connected to another Google account / Apple ID, or the matched account has no password to confirm |
| `422 PROFILE_REQUIRED` | Resend with `firstName` (and optionally `lastName`) |
| `422 APPLE_EMAIL_MISSING` | New Apple account whose Apple ID shared no email address |
| `429 ACCOUNT_LOCKED` / `TOO_MANY_REQUESTS` | Lockout / rate limit |
| `503 FIREBASE_NOT_CONFIGURED` | `FIREBASE_PROJECT_ID` not set |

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
- **Google and phone sign-in:** `src/user/services/firebaseAuth.ts` (Firebase Web SDK, loaded on demand, in-memory persistence,
  invisible reCAPTCHA for SMS codes) and `authService.ts` (token exchange). Configuration: `VITE_FIREBASE_*` in
  the frontend `.env` (`s90ecom-frontend/.env`). When the server asks for a name or the existing account's password, the Login /
  Sign Up page shows that step (`SignInFollowUp.tsx`); the token stays in memory only.
- **Not available yet:** password reset remains disabled until approved and configured.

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
| 401 | `FIREBASE_TOKEN_INVALID`, `LINK_PASSWORD_INVALID` | Google / phone sign-in (see `POST /api/auth/firebase`) |
| 403 | `SIGN_IN_METHOD_NOT_ALLOWED`, `GOOGLE_EMAIL_UNVERIFIED` | Google / phone sign-in |
| 409 | `LINK_PASSWORD_REQUIRED`, `ACCOUNT_LINK_UNAVAILABLE` | Google / phone sign-in: linking an existing account |
| 422 | `PROFILE_REQUIRED` | Google / phone sign-in: name needed for a new account |
| 503 | `FIREBASE_NOT_CONFIGURED` | Google / phone sign-in not configured |
| 429 | `TOO_MANY_REQUESTS`, `ACCOUNT_LOCKED` | Rate limit / lockout |

## Postman

- `postman/S90-Sport-Auth.postman_collection.json` holds 41 requests and 96 assertions.
- `postman/S90-Sport-Local.postman_environment.json` is the environment, with blank credentials.
  Fill in the admin, staff and blocked-customer accounts there; don't commit real passwords.
- `postman/results/auth-run-2026-12-01.txt` is the latest run: 46 requests (including the rate-limit loop), 96/96 assertions passed.

CLI: `npx newman run postman/S90-Sport-Auth.postman_collection.json -e postman/S90-Sport-Local.postman_environment.json`.

## Guest orders and account ownership

Orders placed as a guest are attached to a customer account, and shown in its
order history, **only when the account's email address is verified**. Today
that means Google sign-in with a Google-verified email (`emailVerifiedAt` set).

- **Email + password sign-up:** the address is NOT verified. Guest orders placed
  with it stay private and are not linked or shown, even after sign-in.
- **Phone sign-in:** has no email, so there is nothing to link.
- **Admin › Manual Order:** the order is attached to a registered customer only
  when that customer's email is verified.

Verifying email addresses for password accounts needs an email provider
(SMTP or a transactional email API), which is not configured. Until one is
added and a real verification flow (a signed, expiring link) is built, password
accounts never receive guest orders. There is intentionally no "mark as
verified" shortcut.

## Account profile

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `/api/account/profile` | — | `{ data: { id, firstName, lastName?, email?, phone?, createdAt, emailVerified, phoneVerified, signInMethods, hasPassword } }` |
| PATCH | `/api/account/profile` | `{ firstName?, lastName? ('' removes it), phone? }` | Same as GET |
| POST | `/api/account/password` | `{ currentPassword, newPassword }` | 204; the account's other sessions are signed out |

All three need a customer session and the CSRF header. The email address cannot be changed.

Errors:

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | A field breaks its rule (issue paths such as `phone.number`, `newPassword`) |
| 400 | `CURRENT_PASSWORD_INVALID` | Wrong current password (counts towards the account lockout) |
| 409 | `PHONE_TAKEN` | Another account uses this phone number |
| 409 | `PHONE_CHANGE_NOT_ALLOWED` | The account signs in with its phone number |
| 409 | `PASSWORD_NOT_SET` | Google- or phone-only account (no password to change) |
| 429 | `TOO_MANY_REQUESTS` | 5 wrong current passwords per 15 minutes per IP |
