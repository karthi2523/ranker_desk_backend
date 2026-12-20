# Ranker Desk

Express 5 and TypeScript serve a Next.js 14 client. Prisma 7 uses the PostgreSQL driver adapter. The local SQLite file is unrelated to this service. The API uses a private filesystem for uploads.

## Local setup

Use npm and a Node version compatible with both projects. These checks ran with Node 26.2 and PostgreSQL 18. From PowerShell run the following in the backend folder.

```powershell
Set-Location E:\ranker_desk_backend
npm.cmd ci
npx.cmd prisma generate
```

Keep existing .env values. For a new installation create a private .env with these variables.

| Variable | Purpose |
| --- | --- |
| DATABASE_URL | PostgreSQL URL with percent-encoded credentials, database ranker_desk |
| JWT_SECRET | Random signing secret, for example 48 random bytes encoded as hex |
| HOST and PORT | Defaults are 127.0.0.1 and 4000 |
| SMTP_USER and SMTP_PASSWORD | Gmail address and Google App Password. Legacy EMAIL_USER and EMAIL_PASS are supported. |
| SMTP_HOST, SMTP_PORT, SMTP_SECURE | For smtp.gmail.com use 587 with false (required STARTTLS) or 465 with true (implicit TLS). Restart after editing .env. |
| CASHFREE_APP_ID and CASHFREE_SECRET_KEY | Matching Cashfree Payment Gateway credentials (use sandbox credentials while testing) |
| CASHFREE_ENV and CASHFREE_API_VERSION | Defaults to SANDBOX and SDK API version 2026-01-01. Set PRODUCTION only for live traffic |
| FRONTEND_URL | Frontend origin used for Cashfree return URL and CORS allowlist (default http://localhost:3000) |
| CASHFREE_NOTIFY_URL and CASHFREE_RETURN_URL | Optional HTTPS URLs for webhooks and redirects; omit notify URL during local sandbox testing |
| CORS_ORIGINS | Comma-separated exact origins including protocol and port. Set explicitly in production |
| STORAGE_ROOT | Optional absolute private persistent directory. Defaults to storage in the backend |
| TRUSTED_PROXIES | Optional comma-separated proxy addresses or CIDRs. Only trust proxies that sanitize forwarded headers |

The local ranker_desk database has already been migrated. For an empty database or a database with this migration history, run the following.

```powershell
npx.cmd prisma migrate deploy
npx.cmd prisma migrate status
npm.cmd run dev
```

For a preexisting populated database without Prisma history, back it up and compare its tables with prisma/migrations/001_initial before baselining. Only if they match, use npx.cmd prisma migrate resolve --applied 001_initial and then migrate deploy. Duplicate completed purchases will block migration 002. Reconcile them before retrying. Its check constraints apply to new writes. Validate historical data separately. Never reset a populated database.

In a second terminal run the frontend. On this machine dependencies are already installed. Use npm.cmd ci on a clean checkout.

```powershell
Set-Location E:\ranker-desk-frontend
$env:NEXT_PUBLIC_API_URL='http://127.0.0.1:4000/api'
npm.cmd run dev
```

Open http://localhost:3000. The Next route handler proxies /api to Express. Thumbnails must also be reachable by the browser. For production set NEXT_PUBLIC_API_URL before building. Run npm.cmd run build followed by npm.cmd start in each project. Use HTTPS and a private backend or a trusted reverse proxy. Keep uploads outside any general static web root.

## Accounts and payments

Register and verify an email address to sign in as USER. For the first ADMIN, configure email first, then provide ADMIN_EMAIL and ADMIN_PASSWORD as temporary process variables using a secret manager. Use a new email and a unique password of 14 or more characters up to 72 bytes. Run npx.cmd prisma db seed once and clear those variables. The seed creates an account and refuses to overwrite an existing one. Admin login additionally requires an email code. After an email delivery failure, request a new verification code once delivery is restored.

Login sets a 15-minute HttpOnly, SameSite=Lax cookie and retains the bearer token response for compatibility. Production requires HTTPS. Cookie-authenticated writes require an allowed Origin header. Existing legacy tokens and OTPs require a fresh login or code after this upgrade. One device may be active at a time. The frontend handles an activeSessionExists conflict by requesting confirmation before forceLogin. Logout accepts exceptCurrent for the Devices page. A successful password change invalidates sessions.

POST /api/orders accepts free items only. Paid checkout uses Cashfree Payment Gateway via the official `cashfree-pg` SDK (configured in `SANDBOX` mode by default).

- `POST /api/payment/create-order` (authenticated) accepts only `materialId` or `packageId`, calculates the authoritative INR price from the database under a per-buyer row lock, creates a Cashfree order with `x-idempotency-key`, and returns `{ merchantOrderId, paymentSessionId, cfOrderId, currency, amount, amountInPaise, environment }`. A pending checkout blocks another charge (`409` with `status: PENDING` and existing `merchantOrderId`).
- `POST /api/payment/verify` (authenticated) verifies status server-to-server against Cashfree (`PGFetchOrder` + `PGOrderFetchPayments`) checking order ID, `cf_order_id`, `INR` currency, exact paise amount, and a single `SUCCESS` transaction before granting access atomically and idempotently.
- `GET /api/payment/status/:merchantOrderId` (authenticated) performs the same ownership-scoped status check via GET.
- `POST /api/payment/reconcile` (public, high-entropy `RD_<32 hex>` only) reconciles server-to-server and returns only `{ status }` with no order or user details exposed.
- `POST /api/payment/webhook` validates `x-webhook-signature` and `x-webhook-timestamp` against the **raw JSON body** using constant-time HMAC-SHA256 + `PGVerifyWebhookSignature`, then reconciles payments and full refunds (`REFUND_STATUS_WEBHOOK`) authoritatively via Cashfree APIs.

Handles `COMPLETED`, `PENDING`, `FAILED`, `CANCELLED`, `EXPIRED`, and `REFUNDED` states. Historical `PHONEPE` orders remain untouched and preserve existing course/PDF access; status/verify checks on legacy orders return their stored DB state without calling Cashfree.

### Frontend compatibility note
The frontend (`https://rankerdesk.com`) uses `@cashfreepayments/cashfree-js` (Cashfree JS SDK v3) and selects `mode` from the backend `environment` response (`PRODUCTION` -> `"production"`, `SANDBOX` -> `"sandbox"`), then verifies every result via `POST /api/payment/verify` or `GET /api/payment/status/:merchantOrderId`.

### Northflank + Neon PostgreSQL deployment
- **Build command:** `npm ci && npx prisma generate && npm run build`
- **Start command:** `npx prisma migrate deploy && npm start`
- When `RENDER`, `NORTHFLANK`, `NF_JOB_NAME`, or `NODE_ENV=production` is set, the server binds to `0.0.0.0` automatically. `trust proxy` defaults to `1` on managed hosts (or when `TRUST_PROXY=1`); override with `HOST` / `TRUSTED_PROXIES`.
- Set `DATABASE_URL` (Neon pooled URL with `sslmode=require`), `JWT_SECRET`, `FRONTEND_URL=https://rankerdesk.com`, `CORS_ORIGIN=https://rankerdesk.com`, `CORS_ORIGINS=https://rankerdesk.com,https://www.rankerdesk.com`, `SMTP_*`, `CASHFREE_ENV=PRODUCTION`, `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_NOTIFY_URL=https://<your-backend>.northflank.app/api/payment/webhook`, and `CASHFREE_RETURN_URL=https://rankerdesk.com/payment/return` in Northflank (see `.env.example`).
- Note: Historical `PHONEPE`/`RAZORPAY` orders in PostgreSQL remain untouched for existing user access; do not remove migration `004_phonepe_payments` or delete legacy rows.

## API and verification

[OpenAPI inventory](openapi.json) covers the root and all seven route groups. Regenerate with npm.cmd run docs. Catalog searches use q. Catalog, users, orders and notification lists accept page, limit (1 to 100) and sort (asc or desc). List responses remain arrays by default.

### Notification polling

Authenticated clients can poll GET /api/notifications?includeMeta=true for notifications, unreadCount and pagination. The unread count spans the whole inbox. Pagination totals reflect category and unreadOnly filters. Pages start at 1 with 50 rows by default, newest first with ties sorted by ID. GET /api/notifications/unread-count returns only the badge count. PATCH /api/notifications/{id}/read and PATCH /api/notifications/read-all return updatedCount. DELETE /api/notifications/{id} and DELETE /api/notifications return deletedCount. All operations are scoped to the signed-in account.

Migration 005 keeps existing notifications in GENERAL with null event keys and unknown read timestamps. Payment transitions and buyer notifications commit together. Paid sales also notify verified admins. Public catalog announcements are best effort in batches of 200 verified users. Repeat security alerts of the same kind are suppressed until five minutes of inactivity. Run npm.cmd test with TEST_DATABASE_URL pointing at an isolated local PostgreSQL database ending in _test with the current schema for HTTP coverage.

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
```

Backend lint uses TypeScript unused-code and type checks. Without TEST_DATABASE_URL the HTTP suite is skipped. For integration tests create an empty disposable local PostgreSQL database named ranker_desk_test. Supply its connection URL as TEST_DATABASE_URL. In a fresh terminal run the following from the backend.

```powershell
$env:DATABASE_URL=$env:TEST_DATABASE_URL
npx.cmd prisma migrate deploy
npm.cmd test
$env:TEST_FRONTEND_DIR='E:\ranker-desk-frontend'
npm.cmd test
```

The second run requires a production frontend build and free port 3199. It runs the frontend route tests and proxies API checks through Next. For Edge tests install playwright-core in a separate directory and set TEST_PLAYWRIGHT to its absolute module directory before running the second test. Test email and payment clients are replaced in the test process only. Tests create fixtures and exercise deletion of their own records. Use only disposable databases. Close the test shell afterwards.

Run npm.cmd run typecheck, npm.cmd run lint and npm.cmd run build from the frontend. Standalone npm.cmd test there expects a running frontend on port 3000 or TEST_ORIGIN.

## Deployment checks

Back up PostgreSQL and files together. Review tracked historical assets before publishing this repository. Configure shared rate limiting at the ingress for multi-instance deployments. The built-in counters are process-local and proxy traffic may share a single IP. Review storage quotas, uploaded file scanning, PDF memory use, SMTP delivery, payment retries and production observability before general availability.

## File covers

Run Prisma generate and deploy migration 003_file_thumbnails before starting the updated service. Deploy scripts/render-thumbnail.mjs and the pdfjs-dist assets with dist and the installed dependencies.

Material uploads and edits accept an optional multipart thumbnail (JPEG, PNG or WebP, up to 10 MiB). A new PDF without a custom cover uses its first page. Cover images are public WebP files, at most 480 by 560 pixels. Use a custom image when page one contains private information. Editing a material without uploading an image keeps the current cover.

Package uploads accept an overall thumbnail and per-file images. For each custom file image set hasThumbnail to true in its ordered fileMetadata entry. Append the images as fileThumbnails in that same order. Leave the image out for automatic PDF previews. Other file types retain an icon by default. The package listing and library use the first available file cover if no package image is supplied. All multipart files count toward the existing 50-file request limit.
