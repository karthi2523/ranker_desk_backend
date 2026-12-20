# Ranker Desk backend audit, 20 December 2026

## Scope and evidence

Reviewed the local Express and Prisma working tree, including the pending PhonePe V2 and cookie changes. The pre-audit tree differed from HEAD. All integration writes were confined to a new local, disposable PostgreSQL database and temporary storage. Tests exercise creation and removal of their own fixtures. No changes to existing application data, credentials or migration history were required. The local application database already reported migration 004_phonepe_payments as applied.

The existing type check and build succeeded. The original default suite passed seven tests and skipped the database test. The original database suite passed against a new cluster database. Additional negative and concurrency cases exposed failures. The tests in tests/invariants.test.cjs use isolated service doubles and synthetic data. tests/api.test.cjs exercises Express against real PostgreSQL with simulated mail and provider services. An additional SDK test checks callback authorization and raw JSON handling locally with synthetic credentials. No live checkout, refund, SMTP delivery or external webhook was initiated.

## Reproduced behavior and changes

| Area | Reproduction and root cause | Change and evidence |
| --- | --- | --- |
| Payment evidence | Simulated completed order with a wrong reference, foreign currency, missing attempt, missing transaction ID or pending-only attempt was accepted | src/controllers/paymentController.ts checks the stored provider order, merchant reference when supplied, INR, expected paise and exactly one completed transaction with a matching amount and ID. An unbound local order requires an explicit matching merchant reference. Negative cases deny access. |
| Order creation | A second checkout was created for a pending payment. A provider outage marked it failed. A checkout exception discarded the row. | The buyer row is locked while checking existing orders and reserving a new order. Network calls occur outside the lock. Ambiguous outcomes retain the reservation. Concurrent and sequential API requests initiate only one checkout. |
| State and replay | A browser flag cancelled a pending payment. Stale provider data reopened a terminal order. A late checkout response overwrote order details. | Conditional updates target PENDING only. Completed, cancelled, failed and refunded orders are terminal for ordinary verification. The API tests check ownership, callback replay, a single completed order and notification, and document access. |
| Refund | The completed-order shortcut ignored a full refund callback | Validated refund callbacks use getRefundStatus and compare the original merchant order, refund reference, amount and completed state. A full refund changes entitlement to REFUNDED. Repeated delivery leaves the stream inaccessible. |
| Amount and configuration | A string amount passed validation, paise could overflow PostgreSQL Int, and the environment could enable production | src/middleware/validate.ts and src/utils/phonepe.ts enforce item selection, bounds, sandbox mode and the HTTPS sandbox checkout host. Tests use synthetic provider responses. |
| Free access | A simulated price change between the initial read and insert still granted free access | src/controllers/orderController.ts locks the user and catalog item, checks for a pending charge and rechecks availability and zero price before inserting. |
| Cookie and role handling | Production cookie security depended on request headers. Cookie-only requests without an Origin reached mutation handlers. A cookie-only admin saw only the public package catalog. | src/utils/authCookie.ts, src/index.ts and src/routes/packageRoutes.ts enforce secure production cookies, allowed origins for cookie writes, and the same verified role check for both authentication methods. HTTP tests cover response cookie flags, private packages, CSRF, logout and revocation. |
| Password and OTP | Password changes consumed the OTP separately from the update. Long verification inputs exceeded the bcrypt byte limit. Repeated failed logins had no independent per-account limit. | src/controllers/authController.ts commits OTP consumption, password update and session revocation together. Validation checks 72-byte limits. A hashed email rate-limit key complements the IP limit. Tests check failed attempts, OTP replay, password changes and session termination. |
| Files | An invalid demo path reached the filesystem, and mislabeled content passed MIME validation with a custom image. Invalid package sort metadata was accepted. | src/utils/storage.ts restricts reads to the intended directory and resolves real paths. Material and package controllers use this helper. Validation checks file signatures and metadata. Tests cover inaccessible protected files, valid uploads, invalid content, paid access, refunds and invalid ranges. |
| SMTP | A missing transport configuration rejected an asynchronous invoice task | src/utils/email.ts exits with a generic warning when invoice delivery is unavailable. OTP delivery remains required. Mock transport tests exercise both Gmail TLS configurations. |
| Dependencies | npm audit reported 33 findings including two critical | package.json and package-lock.json update dependencies, align Prisma 7.10.1 packages and override effect to 3.22.6. Nodemailer was upgraded to 10.6.8. Full and runtime npm audits returned zero findings on the tested lockfile. |

## Review notes and operational risks

- Authentication uses bcrypt, signed short-lived JWTs and session nonce hashes. The middleware rechecks the current role, verification state, session status and expiry. OTP hashes are purpose-specific. The JSON bearer token remains available to JavaScript for existing clients. HttpOnly applies to the cookie only. There is no refresh rotation. Check cookie forwarding and secure flags at the deployed Next.js proxy.
- Only trusted proxy addresses should be configured. The frontend proxy can aggregate many users under one IP. In-process limits are not shared between replicas. Use shared throttling and monitor resend volume. Registration and resend responses may reveal account existence.
- Reviewed the route guards, explicit Prisma field mappings, parameterized tagged SQL locks, file ownership and completed-order checks. No unsafe raw string SQL was observed in the reviewed request handlers. Helmet is active. Origins are allowlisted and browser requests without an origin cannot rely on the auth cookie for writes. The high-entropy reconcile endpoint remains public for payment returns and exposes status only.
- Payment callbacks use the installed SDK's static authorization-header validation. Authorization alone does not bind the message body. The server rechecks provider status before changing access. No production credentials or production checkout mode are needed. Only mercury-uat.phonepe.com is accepted for checkout. Validate the actual redirect host, callback payloads and attempt details with PhonePe sandbox before release.
- Uncertain, incomplete or mismatched statuses can leave a pending reservation requiring provider-side reconciliation. There is no scheduled poller, durable notification outbox, automatic partial-refund ledger, refund initiation or dispute workflow. A lost callback or a late settlement after a terminal failure needs manual reconciliation. Do not release a reservation based only on a browser return.
- Application payment logs no longer print order and transaction identifiers. The SDK itself can log OAuth errors. Verify redaction at the deployment log collector before enabling provider traffic. No live provider error was deliberately generated.
- File headers do not establish complete content safety. The existing per-file limit is 1 GiB and multi-file requests, thumbnails and in-memory PDF watermarking can consume substantial resources. Set ingress and storage quotas, scan uploads, protect local storage from untrusted writers and load-test large PDFs. Thumbnails and demos are intentionally public.
- The payment reset utility was not run against any database. Exclude development utilities from production artifacts. No production deployment, browser regression run, penetration test or load test was performed in this audit.

## Verification

Use a new disposable database ending in _test on localhost. Set DATABASE_URL and TEST_DATABASE_URL to that database in a separate test shell, use PHONEPE_ENV=SANDBOX and keep the frontend browser option unset. Never use application data for this suite.

```powershell
npx.cmd prisma generate
npx.cmd prisma validate
npx.cmd prisma migrate deploy
npx.cmd prisma migrate status
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd audit
npm.cmd audit --omit=dev
```

The lint script runs TypeScript with unused symbol checks. The production build uses tsc. The database suite is skipped without TEST_DATABASE_URL. Run npm audit again when the dependency lock or advisory database changes.

Final run on 20 December 2026 completed with 42 tests passed, 0 failed and 0 skipped. Lint, typecheck, production build, schema validation, migration status and both dependency audits passed.
