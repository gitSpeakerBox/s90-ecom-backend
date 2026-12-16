# Sign in with Apple — setup

The code is in place (storefront button, Firebase `apple.com` provider, server verification). Apple sign-in only
works after the manual configuration below, done in the **Apple Developer** account and the **Firebase console**.
No value below is stored in this repository, and nothing secret goes into `VITE_*` variables or frontend code.

Placeholders: `<firebase-project-id>` is the project in `FIREBASE_PROJECT_ID` (backend) / `VITE_FIREBASE_PROJECT_ID`
(frontend); `<auth-domain>` is `VITE_FIREBASE_AUTH_DOMAIN` (by default `<firebase-project-id>.firebaseapp.com`);
`<store-domain>` is the storefront's own domain(s).

## How it works

1. The customer taps **Continue with Apple** (Login or Sign-up page). The browser signs in with Firebase using
   `OAuthProvider('apple.com')` with the `email` and `name` scopes: a popup, or a full-page redirect in home-screen web
   apps, in-app browsers, or where popups are unsupported (`getRedirectResult` finishes it on return).
2. The browser reads the Firebase ID token (`getIdToken()`), signs out of Firebase at once, and sends the token to
   `POST /api/auth/firebase` — the same endpoint and session as Google and phone sign-in.
3. The server verifies the token with the Firebase Admin SDK (signature, project, expiry, sign-in at most 10 minutes
   old). The Apple user ID comes from the verified token (`firebase.identities["apple.com"]`), never from the request.
4. The customer is the account already connected to that Apple ID; otherwise a new customer account. An existing
   account with the same email is never merged automatically: its password is required first (see
   [AUTH-API.md](AUTH-API.md#post-apiauthfirebase--google-apple-and-phone-sms-code-sign-in)).

## 1. Apple Developer account (developer.apple.com)

Requires a paid Apple Developer Program membership and an account holder or admin role.

1. **App ID** — Certificates, Identifiers & Profiles › Identifiers › App IDs: create (or reuse) an App ID and enable
   the **Sign in with Apple** capability. This App ID is the primary one the Services ID groups under.
2. **Services ID** — Identifiers › Services IDs: create a Services ID (its identifier is the "client ID", e.g. in
   reverse-domain form). Enable **Sign in with Apple** on it and click **Configure**:
   - Primary App ID: the App ID from step 1.
   - **Domains and Subdomains**: `<auth-domain>` (and `<store-domain>` if the Firebase auth domain is served from it).
   - **Return URLs**: `https://<auth-domain>/__/auth/handler` (Firebase's authentication handler; copy the exact URL
     shown in the Firebase console's Apple provider settings).
   - If Apple asks to verify a domain, host the file it provides at the path it gives, on that domain.
3. **Key** — Keys: create a key with **Sign in with Apple** enabled, linked to the App ID. Download the `.p8` private
   key (it can be downloaded once) and note its **Key ID**.
4. **Team ID** — shown at the top right of the developer account / in Membership details.

## 2. Firebase console

1. Authentication › Sign-in method › **Add new provider › Apple** › Enable. Enter, under *OAuth code flow
   configuration*:
   - **Services ID** (from step 1.2),
   - **Apple Team ID** (1.4),
   - **Key ID** and the **private key** contents (1.3).

   These are stored by Firebase only. Never put the private key in the repository, `.env` files read by Vite,
   or frontend code.
2. Authentication › Settings › **Authorized domains**: make sure `<store-domain>` (every domain the storefront is served
   from, plus `localhost` for development) is listed. Otherwise sign-in fails with "This website domain is not
   authorized for authentication" (`auth/unauthorized-domain`).
3. No backend change is needed: verification uses the existing `FIREBASE_PROJECT_ID`.

## 3. Private email relay (Hide My Email)

Customers may share an `…@privaterelay.appleid.com` address. The store accepts and stores it like any email; mail to it
is forwarded by Apple **only from registered senders**:

- Apple Developer › Certificates, Identifiers & Profiles › **Services › Sign in with Apple for Email Communication**:
  register every domain / address that emails customers — the store's transactional sender (order confirmations,
  shipping updates) and, if Firebase sends emails (e.g. `noreply@<auth-domain>`), Firebase's sender too.
- The sending domains need SPF (and DKIM) records that pass, or Apple's relay rejects the mail.

## 4. Redirect sign-in and browser storage

Redirect sign-in (home-screen web apps, in-app browsers) needs Firebase's auth handler to work when browsers block
third-party storage. If the storefront domain differs from `<auth-domain>`, follow Firebase's guide
"Best practices for using signInWithRedirect on browsers that block third-party storage" (for example serve the auth
handler from the storefront's own domain and set `VITE_FIREBASE_AUTH_DOMAIN` to it). Popup sign-in, used on ordinary
desktop and mobile browsers, is not affected.

## 5. Check after configuring

- Login page: **Continue with Apple** opens Apple's sign-in; after approving, the customer is signed in and returns to
  the page they came from.
- First sign-in with a new Apple ID creates one customer account (Admin › Users shows the **Apple** method); signing
  in again with the same Apple ID opens the same account, with no duplicate, and keeps the stored name.
- "Hide My Email" works (the account's email is the relay address).
- An Apple ID whose email belongs to an existing account asks for that account's password before connecting.
- Closing the Apple window shows "Apple sign-in was cancelled. Please try again."
