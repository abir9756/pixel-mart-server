# PixelMart — Server (Express 5 API)

Authoritative backend for **PixelMart**, a multi-vendor digital product marketplace. It hosts Better Auth, the REST API, Stripe Checkout session creation/verification, secure signed downloads, Gemini AI recommendations with local fallback, MongoDB aggregations for dashboards and GridFS file storage.

See the workspace-level [`README.md`](../README.md) for the full project documentation (features, API overview, database structure, verification results, deployment).

## Stack

- Node.js (ESM) + **Express 5**, **MongoDB 7** driver
- **Better Auth 1.7** (`better-auth`) with MongoDB adapter + JWT plugin (EdDSA, JWKS); Google OAuth optional
- **Stripe** Checkout Sessions (no webhooks; server-side verification is idempotent)
- **Google Gemini** REST API for recommendations (key server-only; deterministic local fallback)
- **GridFS** buckets `images` (public) and `digitalFiles` (private)
- Zod validation, Helmet, CORS allow-list, express-rate-limit, Multer uploads

## Getting started

```powershell
npm.cmd install
Copy-Item .env.example .env    # fill in values
npm.cmd run seed:reset         # optional: drop + seed demo data
npm.cmd run dev                # http://localhost:4000  (or npm.cmd start)
```

Health check: `GET http://localhost:4000/api/health`.

## Environment variables

See `.env.example` for the full annotated list. The essentials:

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | no | Default `4000`. |
| `CLIENT_ORIGIN` | yes | Comma-separated allowed browser origins; the first is used for Stripe success/cancel URLs. |
| `BETTER_AUTH_URL` | yes | Public base URL of this server (Better Auth callbacks, JWT issuer/audience, JWKS). |
| `BETTER_AUTH_SECRET` | yes | ≥16-char auth secret; also seeds the download-token secret if `DOWNLOAD_TOKEN_SECRET` is unset. |
| `MONGODB_URI` (or `MONGODB_URL`), `DB_NAME` | yes / no | MongoDB connection and database name (default `pixelmart`). |
| `STRIPE_SECRET_KEY`, `STRIPE_CURRENCY` | for payments / no | Stripe test/live secret key; currency default `usd`. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | optional | Enables Gemini recommendations; model default `gemini-3.5-flash-lite` (retired models such as `gemini-2.5-flash` return HTTP 404 for new keys). |
| `DOWNLOAD_TOKEN_SECRET` | recommended | HS256 secret for 5-minute download URLs. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | optional | Enables Google OAuth (redirect URI: `<BETTER_AUTH_URL>/api/auth/callback/google`). |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `BUYER_EMAIL`, `BUYER_PASSWORD`, `SELLER_EMAIL`, `SELLER_PASSWORD` | for seeding | Credentials used by `npm run seed` (passwords follow the same policy as registration). |
| `NODE_ENV`, `TRUST_PROXY` | no | Runtime mode and reverse-proxy trust for rate limiting. |

`.env` is git-ignored; only `.env.example` is tracked.

## Scripts

| Command | Description |
| --- | --- |
| `npm.cmd run dev` | `node --watch src/server.js`. |
| `npm.cmd run start` | `node src/server.js`. |
| `npm.cmd run seed` / `npm.cmd run seed:reset` | Idempotent seed / drop + reseed demo data. |
| `npm.cmd run test:unit` | `node:test` unit tests for pure helpers and serializers (`src/tests/helpers.test.js`, `src/tests/serializers.test.js`). |
| `npm.cmd run test:smoke` | End-to-end HTTP smoke test against a running server + real MongoDB (and Stripe test API when configured). Creates and cleans up its own test data. |

## Source layout

```
src/
  server.js            connects MongoDB, then starts the app
  app.js               Express wiring: helmet, CORS, Better Auth handler (before JSON parser), routes, errors
  config/              env.js (env + integration flags), db.js (collections, GridFS, indexes), auth.js (lazy createAuth/getAuth)
  middleware/          verifyToken.js (JWT via JWKS or session cookie, block check, role guards), upload.js, validate.js, rateLimit.js, error.js
  services/            gridfs.js (buckets + streaming), notifications.js
  modules/
    home/              aggregated storefront feed
    products/          public catalog, filters, facets, detail, reviews
    categories/        public + admin category management
    users/             profile, wishlist, notifications, seller application
    uploads/           image + private digital file uploads, public image serving
    sellers/           public creator profile + seller dashboard APIs
    orders/            buyer orders, admin order oversight
    payments/          Stripe checkout, verify-session, cancel-session, admin payment list
    downloads/         signed download authorization + private file streaming
    reviews/           verified-purchase reviews + admin moderation
    analytics/         buyer / seller / admin aggregation pipelines
    admin/             users, seller applications, products, orders
    ai/                Gemini recommendations + local fallback
  scripts/             seed.js, smoke-test.js
  tests/               helpers.test.js
```

## Security model (summary)

- Better Auth is mounted at `/api/auth/*splat` **before** `express.json()` so it receives the raw request stream.
- `verifyToken` accepts a Bearer JWT (verified with `jose` against `${BETTER_AUTH_URL}/api/auth/jwks` + issuer/audience) or the Better Auth session cookie, then always reloads the user from MongoDB: missing user → 401, blocked → 403 `ACCOUNT_BLOCKED`. Role guards: `verifyAdmin`, `verifySeller`, `verifyBuyer`, `verifyAnyRole`.
- All prices, roles, ownership, product status and payment states are decided server-side. Admin payment/order endpoints are read-only; only Stripe verification marks an order paid.
- Digital files live in the private `digitalFiles` GridFS bucket and are streamed only through a 5-minute signed JWT after verifying a completed paid order that belongs to the requesting buyer.
- Admin protections: cannot block own account or demote/block the last active admin; review deletion and application/product rejection require reasons.

## Verified results (local)

- `npm.cmd run test:unit`: **15 passed, 0 failed**
- `npm.cmd run test:smoke`: **28 passed, 0 failed, 2 skipped notes** (real-card Stripe paid transition and live Gemini answer were not exercised; see the root README)
- Next.js client production build and 46 browser E2E checks passed against this server (details in root README).
