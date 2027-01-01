# Backend hardening + features: change report

Scope: `backend/` only (NestJS 11 / TypeORM / PostgreSQL). `frontend/` was **not** edited. Nothing is committed; all changes are uncommitted in the working tree.

> **READ THIS FIRST (deploy blockers / frontend-breaking):**
> 1. **Access tokens now live 15 min (was 30 days)** and the current frontend has no refresh logic, so users would be signed out after 15 minutes. Until the frontend implements `POST /api/auth/refresh`, set `JWT_ACCESS_TTL=30d` in the environment. Every token issued before this deploy is invalid (new `tv`/`iss`/`aud` claims), so **all users must sign in again once**.
> 2. **`InitialSchema` cannot be run against a database that already has tables.** See [section 5](#5-migration--deployment-steps) for the safe procedure.
> 3. `POST /api/payments/initialize` body changed (`planCode` replaces `duration`); the old body now returns 400. `POST /api/users/me/upgrade-vip` was removed. See [section 3.2](#32-breaking-changes-for-the-frontend).

---

## 1. Files added / modified / deleted

### Added
| File | Why |
|---|---|
| `.npmrc` | `legacy-peer-deps=true`. Pre-existing peer conflict (`@swc/cli` 0.8 vs `@nestjs/cli` 11) blocked every `npm install`. |
| `.env.example` | Documents every variable (required/optional/prod rules). |
| `BACKEND_CHANGES.md` | This report. |
| `src/config/env.validation.ts`, `app-config.service.ts`, `app-config.module.ts` | Boot-time env validation (class-validator) + typed config accessor. App refuses to start on bad env. |
| `src/database/typeorm-options.ts`, `data-source.ts` | One options builder for runtime and the TypeORM CLI (pool size, statement timeout, no logging in prod, sync hard-gated). |
| `src/database/migrations/1794597084208-InitialSchema.ts` | Full-schema baseline migration (see section 5). |
| `src/cache/app-cache.module.ts` | Global cache: Redis if `REDIS_URL`, in-memory LRU otherwise. |
| `src/common/transformers.ts` | Typed `trim`/`trimLower`/`toBoolean` for DTOs (replaces crash-prone inline transforms). |
| `src/auth/token.service.ts` | Access token signing, opaque refresh tokens (hashed), rotation, reuse detection, revocation, session listing. |
| `src/auth/entities/refresh-token.entity.ts`, `user-token.entity.ts` | Session table; hashed single-use reset/verify tokens. |
| `src/auth/dto/refresh-token.dto.ts`, `verify-email.dto.ts` | New endpoints' bodies. |
| `src/subscriptions/**` | Plans, subscriptions, transaction ledger, audit log, entitlement sync, expiry cron, plans seed, controller/DTOs. |
| `src/gamification/**` | Predictions, points ledger, profiles, badges, leaderboard, rule engine, seed, controller/DTOs. |
| `src/payments/dto/initialize-payment.dto.ts`, `verify-payment.dto.ts`, `webhook-raw-body.constants.ts` | Validated payment inputs; raw-body capture config. |
| `src/pick/dto/*.ts` (2 new), `src/league/dto/query-leagues.dto.ts`, `src/users/dto/query-users.dto.ts` | Previously unvalidated query/body params. |
| `src/email/providers/*` (interface, resend, sendgrid, log) | Provider abstraction for email (Resend added). |
| `src/health/health.module.ts`, `cache-health.indicator.ts` | Terminus module + cache probe. |
| Specs (new): `token.service`, `subscriptions.service`, `gamification.service`, `points-rules`, `leaderboard.service`, `config/env.validation`, `common/guards/guards`, `common/filters/all-exceptions.filter`, `common/route-posture`, `payments/gateways/webhook-signatures` | Security-critical coverage (section 6). |

### Modified (summary)
| File | Change |
|---|---|
| `package.json` / lock | New deps; migration scripts; `npm audit fix` (0 critical/high in prod deps now). `nodemailer` removed (unused). |
| `nest-cli.json` | `@nestjs/swagger` CLI plugin enabled so DTO/entity schemas appear in OpenAPI without decorating every field. |
| `eslint.config.mjs` | `no-unsafe-*`/`unbound-method`/`require-await` relaxed for `*.spec.ts` only. |
| `src/main.ts` | Rewritten: helmet, compression, cookie-parser, body limit, raw-body capture for webhooks, exact `trust proxy`, explicit CORS allowlist, strict ValidationPipe, Swagger, pino as app logger, shutdown hooks, keep-alive timeouts. |
| `src/app.module.ts` | Validated config, pino `LoggerModule`, cache, TypeORM via builder, **global** `JwtAuthGuard` + `RolesGuard`, new modules. |
| `src/auth/*` | `auth.service`, `auth.controller`, `auth.module`, `jwt.strategy`, `auth-response.dto`, all DTOs (length caps, typed transforms). |
| `src/users/*` | Entity hardened (`password` `select:false`, `tokenVersion`, lockout, verification, timestamptz, partial index); controller/service/module reworked; admin seed registered and no longer logs the password. |
| `src/tips/*` | VIP leak fixes, id-only creator, cache, grouped stats, settlement hook, composite indexes, DTO fixes, `homeScore`/`awayScore`. |
| `src/payments/*` | Whole module reworked (section 2). |
| `src/pick/*`, `src/league/*` | Admin-only mutations, atomic upserts, bulk seeds, DTO-validated queries, LIKE-wildcard escaping. |
| `src/email/email.service.ts` | Provider abstraction, queue/throttle/retry, new template methods. |
| `src/health/health.controller.ts` | Terminus liveness/readiness. |
| `src/common/guards/*`, `decorators/current-user`, `filters/all-exceptions.filter.ts` | Typed; filter no longer leaks. |
| The 16 stock `*.spec.ts` files | Were all failing scaffolds; replaced with real tests (two are `describe.skip`, see section 7). |

### Deleted
| File | Why |
|---|---|
| `src/auth/strategies/jwt-refresh.strategy.ts` | Was never registered in any module (dead code) and modelled refresh tokens as JWTs; refresh tokens are now opaque + DB-backed. |
| `src/users/vip-expiry.service.ts` | Replaced by `subscriptions/subscription-expiry.service.ts`. |
| `src/users/dto/update-vip.dto.ts` | Unreferenced. |
| `src/payments/dto/create-payment.dto.ts`, `update-payment.dto.ts` | Empty stubs, unreferenced. |

---

## 2. Security issues FOUND and how they were fixed

| # | Severity | Vulnerable code (original) | Problem | Fix |
|---|---|---|---|---|
| 1 | **Critical** | `users.controller.ts` `POST /users/me/upgrade-vip` (`// TODO: Add payment verification`) | Any logged-in user could grant themselves free VIP. | Endpoint removed. VIP can only come from payment-verified `SubscriptionsService.activateFromPayment` or audited admin routes. |
| 2 | **Critical** | `paystack.gateway.ts` `handleWebhook`: `if (secret && signature) {verify}`; `kora.gateway.ts` no verification at all | Webhooks verified only if a signature happened to be sent; omitting the header skipped verification, so anyone could POST a forged `charge.success` and get VIP. Paystack HMAC was over `JSON.stringify(parsedBody)`, not the raw bytes. | Signature **required**; HMAC over the exact raw body (`rawBody` captured in `main.ts` for `/payments/webhook*`); constant-time compare; fail closed if raw body missing. Korapay now verified (HMAC-SHA256; confirm against current Korapay docs before enabling). NOWPayments uses its sorted-key HMAC-SHA512. |
| 3 | **Critical** | gateways `getPriceForDuration`, `verify()` trusting `metadata.duration` | Price maps duplicated per gateway; grant length came from gateway metadata; paid amount/currency never compared. | Prices live in `plans` table. Expected amount is stored in the ledger at checkout; activation requires gateway-reported **amount and currency** to equal it, else the transaction is marked `FAILED`. |
| 4 | **High** | webhook/verify handlers | No idempotency; replays or concurrent deliveries could extend VIP repeatedly; verify endpoint didn't check the reference belonged to the caller (IDOR). | Unique `(gateway, gatewayReference)` ledger row, locked `FOR UPDATE` during activation; replay of a succeeded reference is a no-op. `/payments/verify` checks `tx.userId === caller`. |
| 5 | **High** | `user.entity.ts` `password` selected by default; `users.controller.ts` `GET /users/me` returned the raw entity; `Tip.createdBy` was `eager:true` | **bcrypt hash disclosed** to the user via `/users/me`, and admin email/phone + user rows exposed on the **public** tips feed. | `password` is `select:false`; responses use allowlisted `PublicUserDto`; `createdBy` non-eager and returned as `{id}` only. |
| 6 | **High** | `tips.service.ts` `findAll`: `if (isVip !== undefined) where.isVip = isVip` | `GET /tips?isVip=true` returned all premium tips to anonymous users. | Access tier decided by entitlement, not the query param. |
| 7 | **High** | `tips.controller.ts` `GET /tips/:id` `@Public()` | Any premium tip readable by id, unauthenticated. | 403 unless admin/active VIP. |
| 8 | **High** | `pick.controller.ts` `POST /picks/seed`, `PATCH /picks/usage` | Unauthenticated writes. | Admin-only. Usage increments are atomic upserts. |
| 9 | **High** | `auth.module.ts` `signOptions: { expiresIn: '30d' }`, one secret, `secret: config.get(...)` | 30-day non-revocable access tokens; secret could be `undefined` at boot; no token versioning; refresh just minted another 90d JWT with the same secret and `JwtAuthGuard` (access token accepted as refresh). | Env validation (>=32 chars, access != refresh); 15 min access TTL with `iss`/`aud`; `tokenVersion` (`tv`) checked per request; opaque hashed refresh tokens. |
| 10 | **High** | `auth.service.ts` login/refresh/logout | `logout` was a no-op; no rotation/reuse detection; refresh not revocable. | Single-use rotation, family revocation on reuse, `logout`, `logout-all`, session list/revoke. **Bug found while testing my own implementation:** reuse detection revoked the family but then threw inside the same transaction, rolling the revocation back. Fixed (commit, then throw) and covered by test. Same pattern fixed in `activateFromPayment` (the `FAILED` mark was being rolled back). |
| 11 | **Medium** | reset/verify tokens | Reset token hash lived on the user row and was nulled on use; tokens not tied to a session invalidation. | Separate `user_tokens` table, SHA-256 hashed, single-use (`consumedAt`), older tokens invalidated on re-request; reset bumps `tokenVersion`, clears lockout, revokes all sessions. |
| 12 | **Medium** | login | User enumeration by timing (no bcrypt for unknown users) and no lockout. | Decoy bcrypt compare; progressive lockout (checked *before* password compare); atomic failure counter; forgot-password identical response/time. Register still reveals "already registered" (inherent) and is throttled 5/min. |
| 13 | **Medium** | bcrypt cost 10 | Below policy. | Default/minimum 12 (env-enforced). Existing cost-10 hashes keep working. Max password 72 chars (bcrypt ignores bytes past 72). |
| 14 | **Medium** | `main.ts` CORS `origin: [process.env.FRONTEND_URL, ...]` | Could contain `undefined`; no helmet, body limit, trust-proxy, shutdown hooks. | Explicit allowlist from validated config; helmet, 100 kb body cap, exact `TRUST_PROXY_HOPS`, graceful shutdown. |
| 15 | **Medium** | `jwt.strategy.ts` extractors | Token accepted from `?token=` query string and cookie. | Bearer header only. |
| 16 | **Medium** | `all-exceptions.filter.ts` | Returned `exception.message` for unknown errors (leaks driver/FS text); echoed query string (tokens) in `path`; DB errors mapped to 400. | Generic message for anything unrecognised and all 5xx; no SQL/constraint names; query string stripped; stacks only in server logs. Duplicate key is now 409. |
| 17 | **Medium** | `payments.controller.ts` `GET /payments/config` | Returned `KORA_ENCRYPTION_KEY` to anonymous callers; `console.log` of full webhook payloads. | Key removed from the response; payloads never logged; pino redacts `authorization`, `password`, `token`, `refreshToken`. |
| 18 | **Medium** | `app.module.ts` `synchronize: NODE_ENV==='development'`, `ssl:{rejectUnauthorized:false}` | Sync reachable by env; no pool/statement limits. | `DB_SYNCHRONIZE` rejected at boot in production (and hard-coded false in code); pool size + `statement_timeout`; query logging dev-only; migrations added. |
| 19 | Medium | `RolesGuard` not global | `@Roles()` silently ignored on any controller missing `@UseGuards(RolesGuard)`; auth was opt-in per controller. | `JwtAuthGuard` and `RolesGuard` are global (`APP_GUARD`); `@Public()` is the opt-out. A test enumerates all routes and fails if a mutating route is public unless allow-listed. |
| 20 | Low | `create-tip.dto.ts` `@Type(() => Boolean)` | `isVip:"false"` became `true`. | Explicit boolean transform. |
| 21 | Low | DTO transforms `value.trim()` | Non-string payload threw a TypeError (500). | Typed helpers pass non-strings through to validators (400). |
| 22 | Low | `users.controller.ts` `page`/`limit` as bare `@Query()` | `NaN` flowed into SQL `OFFSET`; unbounded `limit`. | `QueryUsersDto` (bounded). Same for leagues/picks queries. |
| 23 | Low | `users/admin-seed.service.ts` | Never registered in a module (dead) and logged the admin password in plaintext. | Registered, uses config + bcrypt 12, no password logging. |
| 24 | Low | `ILike('%' + userInput + '%')` | `%`/`_` wildcards in user input. | Escaped. |
| 25 | Low | deps | `proxy-addr` critical (relevant to trust-proxy), plus several high. | `npm audit fix`; removed unused `nodemailer`. **0 critical / 0 high in production deps.** (Dev-only and moderate advisories remain; see section 7.) |

---

## 3. API surface

All routes are under `/api` (global prefix). **Auth column:** `public` = no token needed; `JWT` = bearer access token; `admin` = JWT + `admin` role. Authentication is global; anything not marked public requires a JWT. Errors use `{statusCode, timestamp, path, method, message, error}`. Every response carries `X-Request-Id` (an inbound `X-Request-Id` matching `[\w-]{8,64}` is honoured).

Interactive docs: **`/api/docs`** and **`/api/docs-json`** (on by default outside production; off in production unless `SWAGGER_ENABLED=true`). Verified at runtime: 58 paths, 30 schemas, with request-body schemas for old and new DTOs.

### 3.1 Endpoint list

**Auth** (`/api/auth`)
| Method + path | Auth / limit | Body → Response |
|---|---|---|
| `POST /register` | public, 5/min | `{email? \| phoneNumber?, password}` (pw 8-72, upper+lower+digit/symbol) → 201 `AuthResponse` |
| `POST /login` | public, 8/min | `{identifier, password}` → `AuthResponse`. 401 `Invalid credentials` (identical for unknown user/wrong pw); 403 while locked |
| `POST /refresh` | public, 20/min | `{refreshToken}` → `AuthResponse` (new pair; old token is spent). Reuse of a spent token → **403** and the whole session family is revoked |
| `POST /logout` | JWT | `{refreshToken}` → `{message}` |
| `POST /logout-all` | JWT | → `{message}` (revokes every refresh token and bumps `tokenVersion`; all access tokens die immediately) |
| `GET /sessions` | JWT | → `SessionDto[]` `{id,userAgent,ipAddress,createdAt,lastUsedAt,expiresAt,current}` (`current` is always `false`; GET carries no token to compare) |
| `DELETE /sessions/:id` | JWT (owner only) | → 204 (400 if not found / not yours) |
| `GET /me` | JWT | → `PublicUserDto` |
| `POST /change-password` | JWT, 5/min | `{currentPassword,newPassword}` → `{message}`; signs out all sessions |
| `POST /forgot-password` | public, 3/hour | `{email}` → always `{message}` |
| `POST /reset-password` | public, 5/hour | `{token,newPassword}` → `{message}` (single use, 1 h expiry) |
| `POST /resend-verification` | JWT, 3/hour | → `{message}` |
| `POST /verify-email` | public, 10/hour | `{token}` → `{message}`; emailed link is `${FRONTEND_URL}/auth/verify-email?token=...` (24 h) |

`AuthResponse` = `{accessToken, refreshToken, expiresIn (seconds), user: PublicUserDto}`
`PublicUserDto` = `{id, email, phoneNumber, roles: string[], isVip, vipExpiresAt, emailVerified, createdAt}`

**Users** (`/api/users`)
| Method + path | Auth | Notes |
|---|---|---|
| `GET /me` | JWT | `PublicUserDto` |
| `GET /` | admin | `?page&limit(<=100)&search` → `{data, meta}` |
| `GET /search?q=` | admin | |
| `POST /:id/grant-vip` | admin | body unchanged `{duration, customDays?}`; now creates an audited subscription; returns a Subscription |
| `POST /:id/extend-vip` | admin | same body; no longer errors if the user wasn't VIP |
| `DELETE /:id/revoke-vip` | admin | 204 |
| `GET /vip/stats` | admin | `{totalVips, activeVips, expiredVips}` |
| `POST /vip/check-expired` | admin | `{message, movedToPastDue, expired}` |
| `PATCH /:id/roles`, `POST/DELETE /:id/roles/:roleName` | admin | unchanged |
| ~~`POST /me/upgrade-vip`~~ | | **removed** |

**Tips** (`/api/tips`)
| Method + path | Auth | Notes |
|---|---|---|
| `GET /` | public (JWT optional) | `?status&page&limit&isVip&league&country(ignored)&startDate&endDate`. Free tier unless caller is admin/active VIP. Same `{data, meta}` shape |
| `GET /vip` | VIP or admin | |
| `GET /statistics` | public | same shape (now one grouped query, cached 60 s) |
| `GET /:id` | public (JWT optional) | **403** for premium tips if caller isn't entitled |
| `POST /` | admin | unchanged |
| `PATCH /:id` | admin | `odds` max now 100 (matches DB); length limits added |
| `PATCH /:id/status` | admin | `{status, resultNotes?, homeScore?, awayScore?}`; **triggers prediction settlement**; id must be a UUID |
| `DELETE /:id` | admin | 204 |

**Picks / Leagues** (`/api/picks`, `/api/leagues`): reads public (`GET /picks`, `/picks/popular?limit`, `/leagues`, `/leagues/search?q`, `/leagues/popular?limit`, `/leagues/by-country?country`). `POST /picks/seed` and `PATCH /picks/usage {name,category}` are **admin only**.

**Subscriptions** (`/api/subscriptions`)
| Method + path | Auth | Notes |
|---|---|---|
| `GET /plans` | public, cached | `Plan[]` `{id, code, name, priceMinor, currency, interval, intervalCount, features, isPopular, graceDays}` |
| `GET /me` | JWT | current Subscription or `null` |
| `GET /me/transactions?page&limit` | JWT | paginated ledger |
| `POST /me/cancel` / `POST /me/reactivate` | JWT | toggles auto-renew flag (see section 7) |
| `POST /:userId/grant` `{planId, note?}` | admin | audited |
| `DELETE /:userId/revoke` `{note?}` | admin | audited |
| `GET /:userId/audit-trail` | admin | |

Seeded plan codes (same GHS prices as before): `daily` 50, `monthly` 500, `quarterly` 1000, `semiannual` 2000, `annual` 4000 (`priceMinor` is pesewas, e.g. 50000).

**Payments** (`/api/payments`)
| Method + path | Auth | Notes |
|---|---|---|
| `GET /config` | public | `{paystack:{publicKey}, kora:{publicKey}, crypto:{publicKey}}` (values may be `null` if unset; encryption key removed) |
| `POST /initialize` | JWT, 10/min | `{planCode, gateway: paystack\|kora\|crypto, email?, phoneNumber?}` → `{authorizationUrl, reference, gateway, expectedAmountMinor, expectedCurrency}` |
| `GET /verify?reference&gateway` | JWT, 20/min | → `{verified, message, subscription?}`; reference must belong to caller |
| `POST /webhook/:gateway` | public, 60/min | signature-verified against raw body; returns `{status:"success"}`; bad signature 400 |

Webhook URLs to register with gateways: `${BACKEND_URL}/api/payments/webhook/{paystack\|kora\|crypto}`. Crypto plans settle in USD (converted at checkout, stored as the expected amount).

**Gamification** (`/api/gamification`)
| Method + path | Auth | Notes |
|---|---|---|
| `GET /me/stats` | JWT | `{totalPoints, level, pointsForNextLevel, predictionsSettled, predictionsCorrect, accuracy, current/longestWinStreak, current/longestLoginStreak, allTimeRank}` |
| `GET /me/badges` | JWT | unlocked badges with `unlockedAt` |
| `GET /me/streaks` | JWT | `{currentLoginStreak, longestLoginStreak, checkedInToday, currentWinStreak, longestWinStreak, nextMilestone}` |
| `POST /me/check-in` | JWT, 10/min | idempotent per UTC day; +5 pts, milestone bonuses at 7/30/100 days |
| `POST /predictions` | JWT, 20/min | `{tipId, predictedOutcome: win\|lose\|void, predictedHomeScore?, predictedAwayScore?}` (scores both-or-neither). 400 after kickoff or once resulted; 409 if already predicted (final, no edits); 403 for VIP tips if not entitled |
| `GET /predictions?page&limit&status` | JWT | own predictions only |
| `GET /badges` | public | achievements catalogue |
| `GET /leaderboard?period=all_time\|monthly\|weekly&page&limit` | public (JWT optional) | `{period, periodKey, data:[{rank,points,userId,displayName(masked)}], meta, me:{rank,points}\|null}` (rebuilt every 5 min; cached 30 s) |

Scoring: correct call = 10 + `floor(odds)` (capped 50) + 20 for an exact scoreline guess (needs `homeScore/awayScore` set when the tip is resulted). Void tips score nothing and don't affect streaks. Level = `floor(points/500)+1`. Badges (11) and rules are data in the `badges` table. Settlement is triggered when an admin results a tip, with a 5-minute safety-net sweep.

**Health**: `GET /api/health` (readiness alias), `/api/health/live` (process only), `/api/health/ready` (db, cache, heap, rss, disk). All public, not throttled. Response is Terminus format `{status, info, error, details}` (the old `{status:'ok', timestamp}` body is gone; the HTTP 200/503 semantics are what monitors should use).

### 3.2 Breaking changes for the frontend
1. **Token lifetime / refresh** (blocker above). `login`/`register` now also return `refreshToken` and `expiresIn`. The frontend must store the refresh token, call `POST /auth/refresh` on 401 (or before `expiresIn`), and replace *both* tokens each time (the old refresh token is single-use). Handle 403 on refresh as "session revoked: go to login".
2. **Old tokens invalid** after deploy (all users re-login once).
3. **Payments initialize**: send `{planCode, gateway}`, not `{duration, gateway}` (unknown fields now 400). Mapping: duration 1/30/90/180/365 → `daily`/`monthly`/`quarterly`/`semiannual`/`annual`. Fetch plans from `GET /subscriptions/plans`.
4. **`/payments/verify`** response now `{verified, message, subscription}` (was `{verified, message, amount, duration, reference}`).
5. **`/users/me/upgrade-vip` removed.**
6. **`/users/me`** now returns `PublicUserDto` (was the raw entity; fields `createdAt`, `isVip`, `vipExpiresAt` kept, `updatedAt` dropped, `emailVerified` added, `roles` is a string array like `/auth/me`).
7. **`isVip` semantics**: responses now compute `isVip` from `hasActiveVip()` (flag AND unexpired), so a stale flag never shows VIP.
8. **Tips**: `createdBy` is `{id}` only (frontend type expects `email`/`phoneNumber`; they're gone, by design). `?isVip=true` from a non-VIP returns *free* tips instead of premium ones. `GET /tips/:id` returns 403 for premium tips to non-entitled callers. New nullable `homeScore`/`awayScore`.
9. **Validation is stricter**: unknown body/query properties are 400 (`forbidNonWhitelisted`); implicit type conversion is off (each DTO converts explicitly). Password max is 72.
10. **Admin VIP routes** (`grant-vip`, `extend-vip`) return a Subscription instead of a User; request bodies unchanged.
11. **Error statuses**: unique-violation now 409 (was 400); 5xx bodies are generic.
12. **Health** body format (above). `/api/health` path is unchanged.
13. New frontend pages needed: email verification landing (`/auth/verify-email?token=`); optional: sessions list, leaderboard, predictions, badges.
14. **Removed `jwt-refresh.strategy.ts`**: it was never registered or referenced anywhere (the old `POST /auth/refresh` used the *access-token* guard), so nothing else depended on it. The new `/auth/refresh` is public and takes the opaque token in the body.
15. The JWT is no longer accepted from `?token=` or a `jwt` cookie.

---

## 4. Environment variables

Full documented list in `.env.example`. Boot fails with a precise message if invalid.

**Required** (no default): `FRONTEND_URL` (https in production), `JWT_SECRET` (>= 32 chars; `JWT_REFRESH_SECRET` was removed in the follow-up pass), `TRUST_PROXY_HOPS` **in production only**, and either `DB_URL` or `DB_HOST`+`DB_USERNAME`+`DB_NAME` (+`DB_PASSWORD`).

**New, with defaults**: `JWT_ACCESS_TTL=15m`, `JWT_REFRESH_TTL=30d`, `JWT_ISSUER`, `JWT_AUDIENCE`, `BCRYPT_ROUNDS=12` (min 12), `AUTH_MAX_FAILED_LOGINS=5`, `AUTH_LOCKOUT_BASE_SECONDS=60`, `AUTH_LOCKOUT_MAX_SECONDS=3600`, `BACKEND_URL`, `CORS_ADDITIONAL_ORIGINS`, `TRUST_PROXY_HOPS` (no default; required in production), `BODY_LIMIT=100kb`, `DB_SSL`, `DB_SSL_REJECT_UNAUTHORIZED=true`, `DB_SSL_CA`, `DB_POOL_SIZE=10`, `DB_STATEMENT_TIMEOUT_MS=15000`, `DB_SYNCHRONIZE=false` (rejected in prod), `REDIS_URL` (optional), `CACHE_TTL_SECONDS=30`, `WEBHOOK_TOLERANCE_SECONDS=300` (reserved, see section 7), `SEED_CATALOGUES=true`, `SWAGGER_ENABLED`, `LOG_LEVEL=info`.

**Email (Resend)**: `EMAIL_PROVIDER=resend|sendgrid` (default `resend`), `RESEND_API_KEY`, `EMAIL_FROM_EMAIL` (falls back to `SENDGRID_FROM_EMAIL`, then `onboarding@resend.dev`), `EMAIL_FROM_NAME`, `EMAIL_MIN_INTERVAL_MS=600`, `EMAIL_DAILY_LIMIT=100`, `EMAIL_MAX_RETRIES=4`. `SENDGRID_*` remain, used only when `EMAIL_PROVIDER=sendgrid`. With no key for the chosen provider, mail is **log-only** (recipient + subject, never the body, since bodies carry tokens).
Behaviour: one serial queue with a minimum gap between sends (never bursts); retry with exponential backoff + jitter on 429/5xx (non-retryable errors such as a 422 are not retried); renewal/expiry reminders are `low` priority and are **dropped** once 80% of the daily budget is used, keeping the rest for reset/verification/welcome/VIP mail. Counters are per-process (a multi-instance deployment shares the quota only approximately). The `RESEND_API_KEY` in `.env` was used for one real send attempt during testing (rejected by Resend for the `example.com` test address; no mail delivered); all later runs used log-only mode. **Note:** until a domain is verified in Resend, it only delivers to your own account email.

Changed meaning: `JWT_EXPIRATION`/`JWT_REFRESH_EXPIRATION` (in your `.env`) are not read; use `JWT_ACCESS_TTL`/`JWT_REFRESH_TTL`. `THROTTLE_TTL`/`THROTTLE_LIMIT` were never read by the original code either. `KORA_ENCRYPTION_KEY` is now optional/server-only. **Your current `.env` boots as-is** (JWT secrets are 43 chars and differ); `SEED_ADMIN` is read as a strict boolean and, if true, now requires `ADMIN_PASSWORD` >= 12 chars.

---

## 5. Migration / deployment steps

NPM scripts: `migration:generate`, `migration:create`, `migration:run`, `migration:revert`, `migration:show`, `migration:run:prod` (runs compiled `dist`). Migrations are **never** run on boot (so rolling deploys can't race).

### The `InitialSchema` migration
`src/database/migrations/1794597084208-InitialSchema.ts` creates the **entire** schema from nothing (all tables, enums, 29 indexes, 18 foreign keys). I generated it against an empty scratch database and verified, on that database: it applies cleanly; a second `migration:generate` reports **no schema drift**; `migration:revert` and re-run both work. The scratch database was dropped afterwards. **Your dev database was never touched.**

### Fresh environment
`npm run migration:run` then start the app (seeds plans/badges/roles/leagues/picks idempotently).

### EXISTING database that already has tables (e.g. production / your dev DB)

> **WARNING: do NOT apply a TypeORM-generated delta to an existing database.**
> For any column whose *type* changed, `migration:generate` emits
> `DROP COLUMN` + `ADD COLUMN`, **not** `ALTER COLUMN ... TYPE`. Here that means
> `users."vipExpiresAt"`, `users."createdAt"` and `users."updatedAt"`
> (`timestamp` to `timestamptz`) would be **dropped and re-created empty**: every
> user's VIP expiry and signup date would be destroyed.
> Also never run `InitialSchema` on such a database: it starts with `CREATE TABLE "users"`
> and fails (or half-applies). The existing DB was built by `synchronize` and has
> `users`, `roles`, `user_roles`, `tips`, `picks`, `leagues`. The release job
> (`predeploy-migrate`) detects this case and refuses (exit 3) without changing anything.

The safe procedure uses a **reviewed SQL script applied in one transaction**, then tells TypeORM the baseline is in place, and lets the remaining migrations run. **It was rehearsed end to end on a restored copy of the real dev database** (`success-project-test-artifacts\misc\migration-rehearsal\MIGRATION_REHEARSAL.md`): all 255 rows were identical as instants, there was no drift, the VIP backfill was correct and the smoke test passed 25/25. The reviewed script is **`scripts/existing-db-delta.sql`**.

1. **Inventory the time zones.** The old values are `timestamp without time zone`, and their zone has to be supplied once. `users."createdAt"`/`"updatedAt"` were filled by the **database** (`DEFAULT now()`), so run `SHOW timezone` on the old DB. `"vipExpiresAt"` and `tips."kickoffTime"` were written by the **old app server** (Render is UTC). The script and migration `1794700000000` (`TIPS_LEGACY_ZONE`) assume `UTC`, which is UTC+0 with no DST. If either zone differs, edit them before running.
2. **Back up immediately before starting** (`pg_dump -Fc`, plus `--schema-only`), and keep the file off the server. A failed step is recovered by restoring this backup: the hand script and the baseline marker commit separately from the migrations.
3. **Rehearse on a restored copy of that backup first**, then do steps 4-11 on production.
4. **Check that the script still fits** the schema. On the copy, run `migration:generate <path> --dryrun` and compare it with `reference-delta-generated-DO-NOT-APPLY.sql` from the rehearsal folder. If they are identical (expected when prod has the same old schema as dev), `scripts/existing-db-delta.sql` applies as-is. If not, adapt it by these rules:
   - keep every non-destructive statement **except anything a later migration creates**;
   - replace each drop/add type-change pair with `ALTER ... TYPE ... USING`.

   The script therefore deliberately **omits**:
   - the tips `kickoffTime`/`createdAt`/`updatedAt` drop/add pairs and the `IDX_88fb3c4e6b5e8cee97a95d43f8` drop/re-create, plus `uq_subscriptions_one_live_per_user` (all created by `1794700000000`);
   - `push_subscriptions`, `notification_preferences`, `notification_log`, their enums, indexes and FKs (created by `1795259881892-WebPushNotifications`);
   - `idx_subscriptions_expired_grace` and `idx_points_ledger_created` (created by `1795400000000-PerformanceIndexes`).

   (Those two migrations are now also idempotent, with `IF NOT EXISTS` and duplicate guards and the same resulting schema, so a script that accidentally keeps those objects no longer breaks `migration:run`. Excluding them is still the rule.)
5. **Maintenance window: stop the app.** The `ALTER ... TYPE` conversions rewrite `users` (in the script) and `tips` (in migration `1794700000000`) under an ACCESS EXCLUSIVE lock, so every read and write blocks until they commit. The script sets `lock_timeout = '10s'` so it fails fast instead of queueing.
6. **Fingerprint, in UTC epoch seconds** (identical text before and after: the conversion only adds a `+00` suffix to the printed timestamps, so compare epochs, not display strings):
   `PGTZ=UTC psql "$DB" -At -c 'SELECT count(*), extract(epoch from min("createdAt")), extract(epoch from max("createdAt")), count("vipExpiresAt"), extract(epoch from max("vipExpiresAt")) FROM users' -c 'SELECT count(*), extract(epoch from min("kickoffTime")), extract(epoch from max("kickoffTime")) FROM tips'`. Save the output, plus row counts per table.
7. **Apply** `psql "$DB" -v ON_ERROR_STOP=1 -f scripts/existing-db-delta.sql`. It is one transaction: on error, nothing changes. Re-run the fingerprint: the **users** line must be identical.
8. **Mark the baseline.** `npm run migration:show` creates `typeorm_migrations` if it is missing. Then run:
   ```sql
   INSERT INTO typeorm_migrations ("timestamp","name") VALUES (1794597084208,'InitialSchema1794597084208');
   ```
9. **Migrate.** Use a fresh build of the release, then run `npm run migration:run:prod` (or the release job / `npm run migration:deploy`). It applies **three** migrations: `OneLiveSubscriptionAndTipTimestamptz1794700000000` (partial unique index, tips timestamps to `timestamptz` via a guarded `ALTER ... USING`), `WebPushNotifications1795259881892` and `PerformanceIndexes1795400000000` (which creates `pg_trgm` and the trigram indexes, best-effort).
   - The migration CLI does **not** use the app's 15 s `DB_STATEMENT_TIMEOUT_MS`: it uses `MIGRATION_STATEMENT_TIMEOUT_MS` (default `0` = no timeout), so long rewrites and index builds are not killed half-way.
   - All three run in one transaction. On failure, they all roll back.
   - Afterwards, `migration:show` must list all four as `[X]`, and the **tips** fingerprint line must now match too.
10. **Drift check.** `migration:generate <path> --dryrun` must print "No changes in database schema were found". **TypeORM exits with code 1 in that case. That is success**, so don't put it behind `set -e` or a CI step that treats a non-zero exit as failure.
11. **VIP backfill (required).** Run `scripts/backfill-vip-subscriptions.sql` as shipped. It ends in `ROLLBACK`, so read `migrated_users`, `stale_flags_cleared` and the two "problem" queries (both must return 0 rows). Then run a copy whose last line is `COMMIT`. It is idempotent (a second run changes nothing). Step 4 of the script (clearing stale `isVip` flags on lapsed users) is **mandatory**: without it, `GET /users/vip/stats` over-counts VIPs (the rehearsal showed 3 "active VIPs" for 1 real one). Check: `SELECT "userId" FROM subscriptions WHERE status IN ('active','past_due') GROUP BY 1 HAVING count(*)>1` returns no rows.
12. **Deploy** the app with the release env and probe `/api/health/ready`. Log in with a real account and check that a VIP user can open `/tips/vip`. Keep the backup until the release has run cleanly for some days.

Fresh databases skip all of this: just `npm run migration:run` (or the release job).

### Release checklist
1. Set env (section 4): new JWT secrets/TTLs, `FRONTEND_URL` https, `TRUST_PROXY_HOPS` = exact proxy count, gateway keys complete-or-absent, `RESEND_API_KEY`, `NODE_ENV=production`, `DB_SYNCHRONIZE` unset, `DB_SSL=true` if managed Postgres.
2. Until the frontend ships refresh handling: `JWT_ACCESS_TTL=30d`.
3. Run migrations (above). 4. Deploy. 5. Register webhook URLs with each gateway; send a test webhook. 6. Probe `/api/health/ready`.
7. Set `REDIS_URL` if running more than one instance (otherwise cache invalidation and the email quota are per-process).
8. With `DB_SSL=true` the server certificate is verified by default; set `DB_SSL_CA` to your provider's CA (see "Deploying to DigitalOcean").

---

## 6. Verification evidence (actually run)

Final run on the final tree (after the last code change; I also re-ran the build after enabling the Swagger plugin):

```
npm run build   -> exit 0   (nest build)
npm run lint    -> exit 0   (eslint ... --fix; 0 errors, 0 warnings)
npm test        -> exit 0   Test Suites: 24 passed, 2 skipped, 24 of 26 total
                            Tests:       185 passed, 2 skipped, 187 total
```
Baseline before my changes: build passed, **all 16 test suites failed** (stock scaffolds referencing wrong class names / no providers). Lint had not been made to pass; I fixed all issues, with the only config change being relaxed `no-unsafe-*` rules for spec files.

**End-to-end smoke test** (real Nest app + real Postgres 16 scratch DB created purely from `InitialSchema`; script lived outside the repo, not committed): **26/26 checks passed**, run twice (second run also proves seeds are idempotent). It covered: register/login, refresh rotation, **reuse detection revokes the family (persisted)**, lockout, hashed refresh tokens at rest, payment activation idempotency (no double time), amount-mismatch rejected and persisted as `FAILED`, bad/good webhook signature, VIP cache sync, prediction scoring (32 pts), re-settlement does not double-award (one ledger row), daily check-in once/day, badge unlock, all-time/weekly leaderboard SQL, prediction rejected after kickoff, anonymous `?isVip=true` returns no VIP tips, anonymous VIP tip by id forbidden, creator exposes `id` only.
This run also found two real bugs that unit tests/typecheck could not: `FOR UPDATE` across a LEFT JOIN (broke payment activation) and a missing `exports` in `SubscriptionsModule` (DI failure), both fixed.

**HTTP-level probes** on the built server (`node dist/main`): `/api/health`, `/live`, `/ready` = 200 (db+cache+memory+disk up); anonymous `GET /api/tips?isVip=true` returns 0 premium tips; anonymous `/tips/vip`, `/users/me`, `/users`, `POST /picks/seed`, `PATCH /picks/usage` = 401; registering with `roleNames:["admin"]` or `isVip:true` = 400 (`property ... should not exist`); `?page=abc` = 400; forgot-password for an unknown email = same 200 message; login unknown user = 401 `Invalid credentials`; webhook without/with forged signature = 400, **correctly HMAC-signed webhook through the real HTTP stack = 200** (proves raw-body capture); CORS allows `http://localhost:3000`, no `Access-Control-Allow-Origin` for an unlisted origin; helmet headers present; `X-Request-Id` generated/echoed; Swagger UI 200.

### Is it actually wired? (honest answers)
- **Swagger**: yes. `main.ts` builds the document and mounts `/api/docs` (+ `/api/docs-json`); `nest-cli.json` has the `@nestjs/swagger` plugin so DTO/entity properties appear automatically (verified `CreateTipDto`, `RegisterDto`, `InitializePaymentDto`, `SubmitPredictionDto` have their properties in the live spec). `@ApiTags`/`@ApiOperation` are on the new controllers and Auth/Users/Payments/Tips; response schemas are only declared where I added `@ApiProperty` (new DTOs/entities); older response shapes are untyped in the docs.
- **Pino structured logging**: yes. `LoggerModule.forRootAsync` in `app.module.ts` (level from `LOG_LEVEL`, request-id generation/echo, redaction of `authorization`, `cookie`, `password`, `currentPassword`, `newPassword`, `token`, `refreshToken`, `accessToken`, `set-cookie`) and `app.useLogger(app.get(PinoLogger))` in `main.ts`. Dev uses `pino-pretty`; non-dev emits JSON. Confirmed pino output on a live boot. Redaction is path-based on request bodies/headers; it does not scrub arbitrary strings you log yourself.
- **Terminus health**: yes. `HealthModule` is imported in `app.module.ts`; `GET /api/health(/live|/ready)` verified live.
- **Global auth/roles guards, helmet, CORS, raw-body, shutdown hooks**: yes, in `app.module.ts` / `main.ts` (verified above).

---

## 7. Deliberately left undone / known limitations

- **Existing-DB migration path**: rehearsed on a restored copy of the dev database and corrected (section 5, `scripts/existing-db-delta.sql`); still rehearse on a copy of PRODUCTION before running it there.
- **Auto-renewal does not charge anyone.** `autoRenew`, cancel/reactivate, `past_due`, and grace period are modelled and the expiry cron + reminder emails work, but no gateway recurring-billing integration exists (no stored authorization codes/tokens), so "renewal" = the user pays again. `cancel/reactivate` only flip the flag.
- **Replay protection** is idempotency (unique ledger reference + lock) plus signature verification. Paystack/Korapay/NOWPayments don't send a signed timestamp, so a time-window check isn't possible; `WEBHOOK_TOLERANCE_SECONDS` is validated but not used.
- **Korapay signature scheme**: corrected against the official docs (see "Korapay webhook" below); no longer a guess.
- **Crypto**: only GHS-priced plans supported; FX via a free public API with a fixed fallback rate; `partially_paid` is treated as success only if the amount matches exactly (so true partial payments fail as a mismatch, by design).
- **Cursor/keyset pagination**: leaderboard uses rank-range paging (no OFFSET). Tips feed and other lists still use page/limit (the existing contract the frontend uses).
- **Cache granularity**: tips feed invalidates by version bump on every tip write (coarse but correct); the plans cache has no explicit invalidation because plans are seed-managed (no admin plan-edit endpoint exists; if you add one, bump/clear the key `subscriptions:plans:active`).
- **Email quota** is tracked per process. Reminder sends are throttled/dropped, not persisted to a durable queue; a restart loses pending reminders (the next daily run re-selects them).
- **Empty stub controllers**: removed in the final-inspection pass (see "Final-inspection fixes").
- **Session `current` flag** is always `false` (see sessions endpoint).
- **Email verification is not enforced** (no route requires a verified email); it's recorded and exposed as `emailVerified`. Decide where to require it.
- **Remaining npm advisories**: 0 critical/high in production dependencies; moderate/low and dev-tooling advisories remain (e.g. transitive `qs`, `uuid`); `npm audit fix --force` would introduce breaking majors, so I did not run it.
- `users.createdAt/updatedAt`, `tips` timestamps etc. moved to `timestamptz`; if your DB session time zone isn't UTC, review the delta migration output.
- No load/performance testing was done; indexes/N+1 fixes were reasoned from query shapes and the generated schema, not profiled.

---

# Follow-up pass (after the independent inspection)

Source: `BACKEND_INSPECTION.md`. Constraint honoured: **no documented request/response shape was changed**; the only API-visible differences are listed under "API-visible differences". Nothing committed. No real database, email or gateway was touched: migrations and the end-to-end smoke test ran on throwaway scratch databases that were dropped afterwards (the dev database from `.env` was never written to).

## Changes, by item

### 1. Trust proxy (H7)
- `TRUST_PROXY_HOPS` has **no default**. When `NODE_ENV=production` the app **refuses to boot** unless it is set explicitly (0 is valid for a directly exposed server). Outside production an unset value logs a warning at boot.
- Values for common hosts (also in `.env.example`): Render 1, Railway 1, Fly.io 1, Heroku 1, nginx/Caddy on the same box 1, Cloudflare to origin 1, Cloudflare + a load balancer 2, directly exposed 0. Too low and every user shares one IP (per-IP limits block everyone); too high and `X-Forwarded-For` is spoofable.

### 2. Auth lockout
- Failed-login counting **and** the lock decision are a single `UPDATE ... RETURNING` (`auth.service.ts`). Parallel guesses serialise on the row lock and the Nth failure always trips the lock (the old code decided from a stale in-memory count).
- A locked account now returns the **same 401 `Invalid credentials`** body as an unknown account or a wrong password, with the same bcrypt work (decoy), so a lock is no longer an enumeration signal.
- Removed the dead `isLocked()` checks from `JwtStrategy` and `TokenService.rotate` (`lockedUntil` is `select:false`, so they never ran). I deliberately did **not** "fix" them by selecting the column: enforcing a brute-force login lock on live sessions would let anyone who guesses wrong passwords for a victim's email sign the victim out. Hard session cut-off remains `tokenVersion`.

### 3. Webhook errors
- `PaymentsService.handleWebhook`: permanent failures (unknown reference, amount/currency mismatch; ledger already committed as `FAILED`) are logged and answered 200. **Everything else (DB down, deadlock/serialization failure 40001/40P01, timeout, bug) is rethrown as `503`** so the gateway redelivers. Safe to repeat: activation is idempotent on `(gateway, gatewayReference)` under a row lock. A bad signature is still 400.

### 4. Subscriptions
- Migration `1794700000000-OneLiveSubscriptionAndTipTimestamptz`: partial unique index `uq_subscriptions_one_live_per_user` on `subscriptions("userId") WHERE status IN ('active','past_due')`. Existing duplicates are resolved first (latest `currentPeriodEnd` stays live, older live rows become `expired`). Mirrored on the entity (no schema drift).
- `upsertActiveSubscription` locks the **user row** first (a first purchase has no subscription row to lock), reuses the single live row (even one that has lapsed but is not yet swept, so a second row is never inserted) and stacks from `max(now, currentPeriodEnd)`. Inside the paid period it stacks on the end; once past the end (grace) it restarts from now. Grace days already used are no longer eaten (a 30-day plan paid 2 days into grace gave 28 days; now 30).
- Expiry-sweep status flips are conditional `UPDATE ... WHERE id AND status AND date-guard`, so a concurrent payment is never overwritten.

### 5. Crypto verify (H5)
- Crypto is now **explicitly webhook-driven**. NOWPayments' status API is keyed by payment id (which we only learn from the IPN) and the old invoice lookup was keyed differently from our `order_id`, so it could never work. `CryptoGateway.verify` no longer calls NOWPayments; it returns `{verified:false, message}` telling the client to poll `GET /api/subscriptions/me`.
- `PaymentsService.verifyPayment` now answers `verified:true` **from the ledger** once the transaction is `SUCCEEDED` (for every gateway: no second gateway call, no re-activation). That is how a crypto payment confirmed by the signed IPN becomes visible through `/payments/verify`.
- Underpayment hardening beyond the inspector's fix: when the IPN reports both `pay_amount` and `actually_paid` and the customer paid less, the reported amount is scaled down so the activation amount check fails (ledger `FAILED`) instead of granting VIP.

### 6. Cleanups
- **`BODY_LIMIT` is real.** `bodyParser:false` in `NestFactory.create`; the explicit `json({limit})` is the only parser and also captures `req.rawBody` for webhook routes. Verified over real HTTP: a 3 kb body with `BODY_LIMIT=2kb` returns **413**, and a correctly signed webhook still verifies (200; forged 400).
- **`JWT_REFRESH_SECRET` removed** from schema/config (refresh tokens are opaque and DB-backed). A leftover value in `.env` is ignored. The "must differ from JWT_SECRET" rule is gone.
- **DB TLS**: with `DB_SSL=true` the server certificate is now **verified by default**. New env `DB_SSL_REJECT_UNAUTHORIZED` (default `true`) and `DB_SSL_CA` (PEM, `\n` for newlines). If a managed provider's chain fails verification, set `DB_SSL_CA` (preferred) or, as a last resort, `DB_SSL_REJECT_UNAUTHORIZED=false`. This is a behaviour change from the previous always-`false`.
- **Tips timestamps** `kickoffTime`/`createdAt`/`updatedAt` are `timestamptz` (entity + the migration above), written as `ALTER COLUMN ... TYPE timestamptz USING "col" AT TIME ZONE 'UTC'` and guarded to skip columns already `timestamptz`. Nothing is dropped or re-added. If your Node servers did not run in UTC, change `TIPS_LEGACY_ZONE` at the top of the migration first.
- **Runtime entity loading**: `app.module.ts` now uses `autoLoadEntities` instead of a filesystem glob. While verifying this pass I found the built server failing at boot with `EntityMetadataNotFoundError: No metadata for "Plan"`: the glob loader and Nest's `require` produced two different `Plan` classes (module-cache path-case mismatch on Windows), which `ts-node` runs never showed. Entities are now registered by class via each module's `forFeature`; the standalone CLI data-source keeps its glob.
- **Body-parser errors**: an oversized body used to come back as a generic 500; it is now **413**, and malformed JSON is **400** with the fixed text `Malformed JSON body` (V8's own message can quote the submitted body, e.g. a password).

### 7. Existing-database procedure (H6) and VIP backfill
- Section 5 above was rewritten. It now states that TypeORM's generated delta emits `DROP COLUMN` + `ADD COLUMN` for type changes (which would have destroyed `users.vipExpiresAt/createdAt/updatedAt`), and gives a procedure built on a **hand-written SQL script with `ALTER ... USING`**, a before/after fingerprint comparison, marking `InitialSchema` as applied, and a drift check.
- New reviewable `scripts/backfill-vip-subscriptions.sql` (idempotent; ends in `ROLLBACK` by default; includes verification queries and an optional stale-flag cleanup). It is not wired to any npm script, migration or deploy hook, and was **not run against any real database**. I did run it twice (COMMIT variant) on a scratch database to confirm it inserts one subscription per live VIP user with a matching end date, skips lapsed users, and is idempotent.

### 8. Swagger response schemas
- Added `@ApiOkResponse` / `@ApiCreatedResponse` / `@ApiNoContentResponse` with typed classes to **every controller** (auth, users, tips, subscriptions, payments, gamification, picks, leagues, health). New classes live in `src/common/dto/response-schemas.dto.ts` (paginated wrappers, stats, streaks, leaderboard, payment init/verify/config, ...); entities and DTOs already typed by the CLI plugin are reused.
- Verified on the live `/api/docs-json`: **63 operations, 60 with a typed 2xx response**; the other 3 are the health probes, whose 200/503 schemas Terminus generates inline. Property lists confirmed for `LeaderboardResponseDto`, `AuthResponseDto`, `PaginatedTipsDto`, `MyStatsDto`, `VerifyPaymentResponseDto`, `InitializePaymentResponseDto`.
- Caveat: the schemas document the wire shape; they are not enforced at runtime. Admin user-list items are documented as a stable subset (`AdminUserDto`); the endpoint still returns the underlying entity fields too.

### 9. Regression tests added
- **H1** `common/throttler.config.spec.ts`: a throttler named `default` is registered, **every `@Throttle()` in the codebase names a registered throttler** (fails if one dangles), and login/forgot/reset are tighter than the global default.
- **H2** `subscriptions/subscriptions.lifecycle.spec.ts`: a sweep with an expired old row plus a newer live one keeps VIP on with the new end date; clears only when nothing live is left; the conditional flip does not touch a row a payment already moved.
- **H3** `payments/gateways/crypto.gateway.spec.ts`: `partially_paid` rejected; non-final states ignored; underpaid `finished` scaled so the amount check fails; over-payment OK; `verify` never calls NOWPayments. `payments/payments.verify.spec.ts`: ledger fast path.
- **Lockout** (`auth.service.spec.ts`): single atomic statement (no read-modify-write), N parallel guesses, locked == unknown (same body, decoy bcrypt, the real hash is never compared). `guards.spec.ts`: live sessions are not subject to the login lock.
- **Webhook retry** (`payments.service.spec.ts`): permanent errors acknowledged; DB/serialization/deadlock errors become 503; redelivery after a transient failure activates once.
- Also: subscription one-live-row and grace-stacking, env validation (trust proxy, TLS, removed secret), and filter tests (413/400 mapping, no echo of parser text).

## API-visible differences (none change a documented request/response shape)

| Where | Before | Now |
|---|---|---|
| `POST /auth/login` for a **locked** account | 403 "Account temporarily locked..." | **401** `Invalid credentials` (identical to unknown/wrong password) |
| `GET /payments/verify` for **crypto** | attempted a lookup that could not work | `{verified:false, message}` until the signed IPN activates, then `{verified:true, subscription}` from the ledger. Poll `GET /subscriptions/me`. |
| `GET /payments/verify` for an already-activated reference (any gateway) | called the gateway again | answers from the ledger, no gateway call |
| `POST /payments/webhook/:gateway` on transient server errors | 200 (event lost) | **503** (gateway retries); permanent errors still 200; bad signature still 400 |
| Request body over `BODY_LIMIT` / malformed JSON | 500 / V8 message | **413** / **400** `Malformed JSON body` |
| Paying while `past_due` (in grace) | new period stacked on the old end (grace days lost) | new period starts now |
| Env / config | `JWT_REFRESH_SECRET` required; `TRUST_PROXY_HOPS` defaulted to 0; DB TLS unverified | `JWT_REFRESH_SECRET` ignored; `TRUST_PROXY_HOPS` required in production; DB TLS verified by default |

Tip `kickoffTime`/`createdAt`/`updatedAt` remain ISO-8601 strings in responses.

## Verification evidence (this pass, final tree)
```
npm run lint   -> exit 0   (0 errors, 0 warnings)
npm run build  -> exit 0
npm test       -> exit 0   Test Suites: 28 passed, 2 skipped (30 total)
                           Tests:       218 passed, 2 skipped (220 total)
```
(Previous pass: 24 suites / 185 tests.)
- **Migrations on scratch databases only**: both migrations apply from empty; `migration:generate` afterwards reports "No changes"; revert and re-run work. A legacy-shaped `timestamp` row came out unchanged as an instant after the `USING` conversion; two live subscriptions for one user were reduced to one; a second live row is rejected by the index (`23505`).
- **Smoke test** (real Nest app against real Postgres, script kept outside the repo, scratch DB): **29/29 passed**, including 6 parallel wrong guesses all counted with the lock tripped, a locked account returning the same 401 body, and 3 concurrent first payments producing exactly **one** live subscription with all three periods stacked.
- **HTTP probes on the built server**: boots with `autoLoadEntities`; `/api/docs-json` 63 operations, 60 typed; 3 kb body against a 2 kb limit gives 413; signed webhook 200, forged 400; a production environment without `TRUST_PROXY_HOPS` is refused at validation and accepted once it is set. The JSON-parse-message masking was added after that probe run and is covered by a unit test only.

## Still open / not done
- The legacy-to-new migration path is documented and its building blocks were verified, but the **whole path was not run against a real legacy database** (none available). Rehearse it on a restored backup.
- Korapay signature scheme: superseded, see "Korapay webhook" below.
- The two empty-controller spec placeholders and the stock `test/app.e2e-spec.ts` are unchanged (see section 7).
- The 3 health probes' success schema is Terminus-generated rather than a named class.


---

# Web push (PWA notifications)

Standard Web Push (VAPID, `web-push` library). Backend only; the service worker and opt-in UI are built later against the **frontend contract** below. Every existing API is unchanged (additive only).

> Status: implemented and verified; see "Implementation notes", "Migration" and "Verification" at the end of this section for exactly what was run and what could not be tested.

## Disabled mode
Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` to enable. If any is missing or invalid the module boots **disabled**: it logs once (`Web push is DISABLED: ...`), `GET /api/notifications/config` returns `{enabled:false, publicKey:null}`, `subscribe`, `test` and the broadcast return **503**, crons do nothing, and startup never fails. Preferences and the device list still work (they are plain DB reads/writes).

### Generating keys (never commit or log them)
```
npx web-push generate-vapid-keys
```
Put the output in your host's secret store / `.env` (git-ignored). `VAPID_SUBJECT` is `mailto:ops@your-domain` or an `https://` URL. **Rotating the pair invalidates every browser subscription** (the browser's `applicationServerKey` no longer matches) and makes stored subscriptions unreadable (they are encrypted with a key derived from `VAPID_PRIVATE_KEY`), so users must re-subscribe. Optional `PUSH_EXTRA_ENDPOINT_SUFFIXES` extends the push-service host allow-list.

## Data (new migration only)
| Table | Purpose |
|---|---|
| `push_subscriptions` | one row per device. **endpoint, p256dh and auth are stored AES-256-GCM encrypted** (`*Enc`); `endpointHash` (SHA-256) is unique and is the lookup key; also `endpointHost`, `deviceLabel` (derived from the User-Agent, e.g. "Chrome on Android"), `createdAt`, `lastSuccessAt`, `failureCount`, `revokedAt`. Endpoints/keys are never returned by any API or logged. |
| `notification_preferences` | one row per user: `kickoffReminders`, `predictionSettled`, `streakAtRisk`, `vipExpiry`, `newVipTips`, `newFreeTips` (all default `true`), `quietHoursEnabled` (true), `quietHoursStart` (22), `quietHoursEnd` (8), `timezone` (IANA, default `UTC`). Opt-in itself happens at the subscription level (browser permission + subscribe). |
| `notification_log` | dedupe + audit: `userId`, `type`, unique `dedupeKey`, `status` (`pending`/`sent`/`failed`), `attempts`, `delivered`, `meta` (admin broadcasts: actor + batch id). No payload text, no endpoints. |

Indexes: unique `endpointHash`; partial `(userId) WHERE revokedAt IS NULL`; unique `dedupeKey`; `(userId, createdAt)`; `(type, createdAt)` (test rate limit, pruning). Log rows older than 90 days are pruned daily.

## Endpoints (all under `/api/notifications`)
| Method + path | Auth / limit | Body -> Response |
|---|---|---|
| `GET /config` | public | -> `{enabled: boolean, publicKey: string \| null}` |
| `POST /subscribe` | JWT, 20/hour | `{endpoint, expirationTime?, keys:{p256dh, auth}}` -> **201** `PushSubscriptionView`. Upserts by endpoint (a device re-subscribing, or a different account on the same browser, moves the row to the caller). Keeps the caller's **newest 5** devices. 400 invalid shape / non-allow-listed host / non-https; 503 when disabled |
| `DELETE /subscribe` | JWT, 20/hour | `{endpoint}` -> **204** (idempotent; only ever removes the caller's own row, and never reveals whether someone else has it) |
| `GET /subscriptions` | JWT, 30/min | -> `PushSubscriptionView[]` = `{id, deviceLabel, host, createdAt, lastSuccessAt}` (no endpoint, no keys) |
| `GET /preferences` | JWT, 30/min | -> `PreferencesDto` (defaults when no row exists) |
| `PUT /preferences` | JWT, 10/min | any subset of the `PreferencesDto` fields (merge) -> full `PreferencesDto`. `timezone` must be a valid IANA zone; hours are integers 0-23 |
| `POST /test` | JWT, 3/hour (also enforced per user via the log, multi-instance safe) | -> `{devices, delivered}`; 429 when over the limit; 503 when disabled. Bypasses preferences and quiet hours |
| `POST /admin/broadcast-vip-tips` | admin, 2/hour | `{count?: 1-50, dedupeToken?: string}` -> **202** `{batchId, audience}` (audience = users with live VIP access by the real entitlement rule, i.e. a live `subscriptions` row, paid or admin-granted, plus admins, with a live device and `newVipTips` on). Fan-out runs in the background through the bounded sender; idempotent per `(batchId, user)`; the default batch id is the current hour, so an accidental double click does not double send. Audited in `notification_log.meta` (actor id + batch id) |

`PreferencesDto` = `{kickoffReminders, predictionSettled, streakAtRisk, vipExpiry, newVipTips, newFreeTips, quietHoursEnabled: boolean, quietHoursStart: number, quietHoursEnd: number, timezone: string}`.

## Triggers
All are idempotent through a unique `dedupeKey` claimed before sending, run under a Postgres advisory lock (one instance per tick), respect the category preference, **quiet hours in the user's timezone** and skip users with no live device. A claim that ended `failed` may be retried up to 3 times.

| Trigger | When | dedupeKey | Notes |
|---|---|---|---|
| Kickoff reminder | every 5 min; pending predictions whose kickoff is 55-65 min away | `kickoff:{predictionId}` | body never names the match |
| Prediction settled | after the settlement transaction **commits** (never inside it) | `settled:{predictionId}` | points + streak only; a push failure can never fail or roll back settlement |
| Streak at risk | hourly at 18:00-20:59 **UTC**; users with a login streak >= 2 who have not checked in today (UTC day) | `streak:{userId}:{utcDate}` | streaks reset at UTC midnight, so the window is UTC for everyone; the user's timezone only drives quiet hours |
| VIP expiring | existing daily 09:00 reminder job, 72 h window | `vip-expiring:{subscriptionId}:{periodEndDate}` | **push replaces the email**: if the push was sent (or already sent) the email is skipped; otherwise the email goes as before. Saves the Resend daily budget |
| VIP expired | existing hourly sweep, only when the user has no other live subscription | `vip-expired:{subscriptionId}` | push only (no email was sent for expiry before, none added) |
| New VIP tips | admin endpoint above | `vip-tips:{batchId}:{userId}` | generic copy, deep link `/tips/vip` |

### Payload (JSON in the push body; the service worker reads exactly this)
```json
{ "v": 1, "type": "kickoff_reminder", "title": "Kickoff reminder",
  "body": "A match you made a prediction on starts in about an hour.",
  "url": "/tips/<tipId>", "tag": "kickoff-<predictionId>", "timestamp": 1790000000000 }
```
`type` is one of `kickoff_reminder | prediction_settled | streak_at_risk | vip_expiring | vip_expired | new_vip_tips | new_free_tips | test`. `url` is always a same-origin **path** (`/tips/<id>`, `/tips/vip`, `/vip/pricing`, `/`). `tag` collapses duplicates. TTLs: kickoff 30 min, settled 6 h, streak 3 h, VIP 24 h, new VIP tips 2 h, test 5 min.

**Automatic new-tip alerts** (`NotificationTipAlertsService`, migration `NewTipAlerts1797050000000`). Every minute, under one advisory lock: house tips that are publicly visible (posted, or scheduled and past `publishAt`), not kicked off and not yet batched are collected; 10 minutes after the first one became visible (or when one kicks off within 30 minutes) they go into ONE `tip_alert_batches` row (`tip_alert_items."tipId"` is the primary key, so a tip is batched once across instances). Each user with a live device and the preference on (`newFreeTips`; VIP: `newVipTips` + live VIP access or admin) then gets one grouped push listing the fixtures released since their last alert of that kind ("3 new free tips are up: Port Vale v Fleetwood, ..."), capped at 2 per kind per UTC day (manual VIP broadcasts count towards the VIP cap). Dedupe key `tips-<kind>:<newest batch id>:<user>`. Quiet hours defer (not skip): once they end, one message covers everything from the last 12 hours that has not kicked off. Pushes carry fixture names only (public in the free feed and the VIP teaser), never picks, odds or analysis. Tipster tips are not announced (they never enter the house feed). Tips already public when the migration runs are marked as announced.

### Copy and responsible gambling
Copy is neutral and informational: no urgency or pressure language, no loss framing, no promises or implied guarantees, no emails/odds/picks/analysis/match names (premium content never transits third-party push services), nothing aimed at minors. The product is **18+**; pushes go only to signed-in, opted-in users. The opt-in screen should state: *"Notifications are optional and can be turned off any time. Predictions are for entertainment; please play responsibly (18+). If gambling is a problem, help is available."* The backend has no age/date-of-birth data, so an age gate at registration is a product decision outside this change.

## FRONTEND CONTRACT (for the later frontend agent)
1. **Feature detect**: `'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window`. Otherwise hide the UI.
2. **Config**: `GET /api/notifications/config`. If `enabled` is false, hide the opt-in UI.
3. **Permission timing**: never prompt on page load. Show an in-app explainer (with the responsible-gambling note) after a user action (e.g. a "Turn on reminders" button on the predictions screen), then call `Notification.requestPermission()`. If `denied`, show how to re-enable in browser settings; do not re-prompt.
4. **Subscribe** (signed in): `const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })` where `publicKey` is the base64url string from `/config` (pass it as a `Uint8Array` via a base64url decode if the browser requires). Then `POST /api/notifications/subscribe` with `sub.toJSON()` -> `{ endpoint, expirationTime, keys: { p256dh, auth } }`. On 201 store nothing secret client-side. Optionally set the timezone: `PUT /api/notifications/preferences { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }`.
5. **Service worker `push` event**: parse `event.data.json()` (guard with try/catch and a generic fallback), then `showNotification(payload.title, { body: payload.body, tag: payload.tag, timestamp: payload.timestamp, data: { url: payload.url }, icon, badge })`. `userVisibleOnly: true` means every push **must** show a notification.
6. **`notificationclick`**: `event.notification.close()`, read `event.notification.data.url`, **accept only values starting with `/` (and not `//`)**, then focus an existing window and `navigate(url)` or `clients.openWindow(url)`. Unknown paths should fall back to `/`.
7. **Unsubscribe**: `const sub = await reg.pushManager.getSubscription(); await fetch DELETE /api/notifications/subscribe { endpoint: sub.endpoint }; await sub.unsubscribe()`. Do this on user toggle-off and on logout from a shared device. The server also removes subscriptions itself when the push service reports 404/410.
8. **Re-subscribe**: on login, compare `pushManager.getSubscription()` with the server list only by calling `POST /subscribe` again (it is an upsert); handle `pushsubscriptionchange` in the service worker the same way.
9. **Settings screen**: `GET/PUT /preferences`, `GET /subscriptions` (device list), and a "Send test notification" button (`POST /test`, handle 429/503).
10. **iOS caveat**: on iOS/iPadOS 16.4+ web push works **only for the installed home-screen PWA** (Add to Home Screen), not in a Safari tab, and the permission prompt must come from a user gesture inside the installed app. Show "install first" guidance on iOS Safari.

### Browser support caveats
Chrome/Edge/Firefox/Opera/Samsung Internet (desktop + Android): supported. Safari 16+ on macOS: supported; iOS 16.4+: installed PWA only. In-app browsers (Instagram, Facebook, many Android webviews) and some private modes do not support push. Delivery is best-effort and timing is decided by the push service/OS (battery savers, Focus modes, and browser "quiet" permission UI can suppress or delay it). Do not treat push as the only channel for anything important.

## Implementation notes
- Module: `src/notifications/` (`NotificationsController`, `NotificationsService`, `PushSenderService`, `PushCryptoService`, `NotificationTriggersService`, entities, DTOs, copy, endpoint policy, quiet-hours). Gamification and the subscription-expiry job import it (never the reverse), so there is no cycle.
- **`web-push` is pinned to `3.6.7`** (CommonJS). npm resolved `4.0.0`, which is ESM-only and cannot be loaded by Jest or by a CommonJS build on Node < 22.12, so it was deliberately not used.
- Sender: at most **5 requests in flight** process-wide (queue beyond that), **3 attempts** on 429 / 5xx / network errors with exponential backoff + jitter (Retry-After honoured, capped at 10 s), 404/410 are terminal and revoke the subscription, other 4xx are not retried, payloads over 3.5 KB are refused, nothing sensitive is logged.
- Fan-out jobs (broadcast, kickoff, streak) process users in chunks of 10 on top of that global cap, and each cron is guarded by a Postgres advisory lock (new `common/advisory-lock.ts`, same approach as the expiry job).
- Failure handling on devices: a failed delivery increments `failureCount`; the subscription is revoked after 5 consecutive failures; a success resets it. Subscriptions that can no longer be decrypted (VAPID pair rotated) are revoked on first use.
- A user keeps their **newest 5** devices; subscribing a 6th removes the oldest.
- Settlement: `GamificationService.settleTip` collects outcomes inside the transaction, and only after it commits calls `NotificationsService.notifyPredictionsSettled` fire-and-forget (errors are caught and logged). Settlement was changed only by adding that call and one constructor parameter.
- Subscription-expiry job: before sending a renewal e-mail it tries push; if push was sent (or already sent for that period) the e-mail is skipped, otherwise the e-mail goes out exactly as before. A new `SubscriptionsService.sweepExpirationsDetailed` reports which subscriptions expired; the existing `sweepExpirations` (and so `POST /users/vip/check-expired`) keeps its exact return shape.
- No existing endpoint or response shape changed; everything is additive.

## Migration
`src/database/migrations/1795259881892-WebPushNotifications.ts` (new file only; existing migrations untouched). It was generated against a scratch database that already had the two earlier migrations applied, then hand-checked: it only `CREATE`s the three tables, two enums, the indexes and three `ON DELETE CASCADE` foreign keys to `users`; it alters nothing that exists. Run `npm run migration:run` (fresh DBs run all three in order; an already-migrated DB runs just this one). It needs no data migration and no downtime.

## Verification (what was actually run)
```
npm run lint   -> exit 0 (0 errors, 0 warnings)
npm run build  -> exit 0
npm test       -> exit 0   Test Suites: 33 passed, 2 skipped (35)   Tests: 313 passed, 2 skipped (315)
```
(Before web push: 28 suites / 218 tests. New: sender, helpers/copy/endpoint-policy/quiet-hours, service, controller, settlement-hook isolation; plus the route-posture and throttler specs now include the notifications controller.) All use a mocked web-push client; no real push service was contacted.
- **Scratch database** (created and dropped; the `.env` database was never used): the migration applies on top of the two earlier migrations, `migration:generate` reports **no drift**, and revert/redo both work.
- **End-to-end smoke** (real Nest app + real Postgres on the scratch DB, fake push client, throwaway in-memory VAPID pair, script kept outside the repo): **39/39 checks passed**, covering encryption at rest (endpoint/keys absent from the stored row), safe view only, dedupe (second identical trigger sends nothing), preference-off and quiet-hours gating (a quiet-hours skip does not burn the dedupe key), 410 auto-revoke, 503 retried exactly 3 times then counted as a failure, ownership (another user cannot unsubscribe my device; a shared browser moves to the latest account), the 5-device cap, SSRF rejections (http, unknown host, IP literal, custom port, credentials in URL), the 3/hour test limit (429), the kickoff trigger over the real SQL (sent once for a prediction ~60 min away), settlement push sent after commit and **a push failure not failing or rolling back settlement**, the streak nudge in the user's local evening (and not outside it), VIP-expiring push returning "handled" so the e-mail is skipped (and false with no device), and the admin broadcast (audience count, generic copy, idempotent per batch, audit meta with actor + batch).
- **Built server over HTTP** (`node dist/main`, scratch DB): in **disabled mode** it boots, logs `Web push is DISABLED: ...` once, `GET /config` returns `{enabled:false, publicKey:null}`, `subscribe` and `test` return **503**, preferences still work, unauthenticated calls are 401, unknown body fields (e.g. `userId`) and bad key shapes are 400, a non-admin broadcast is 403, and all 8 notification operations have typed Swagger responses (18/18 checks). With a throwaway in-memory VAPID pair it reports `enabled:true` with a public key, `subscribe` returns 201 with the safe view only, invalid hosts/shapes are 400, the device list never shows endpoints or keys, and the private key does not appear in the server log (17/17 checks; `/test` was deliberately not called in this mode because it would contact a real push service). Note the routes' per-IP throttles (`/test` 3/hour, broadcast 2/hour) are in-memory per process, which is why repeated check runs against one server hit 429 until it was restarted.

## NOT testable without real devices / services (not tested)
- Real delivery through FCM, Mozilla autopush, Apple (web.push.apple.com) or WNS, including real VAPID acceptance by each service, real 404/410 behaviour, payload encryption interop, and push-service rate limiting.
- The browser side: permission prompts, `pushManager.subscribe`, the service worker `push` / `notificationclick` handlers, `pushsubscriptionchange`, and the installed-PWA requirement and behaviour on iOS 16.4+.
- OS/vendor behaviour: battery optimisation, Focus/Do Not Disturb, Chrome's quiet-notification UI and delivery latency/ordering.
- Multi-instance contention on the advisory-lock crons was reasoned from the existing expiry-job approach and the unique-key claim, not load-tested.
- The unverified part of the endpoint allow-list: real endpoint hostnames can change; `PUSH_EXTRA_ENDPOINT_SUFFIXES` exists for that.


---

# Push review fixes

Source: `BACKEND_PUSH_INSPECTION.md` (conditional go). Additive only: **no endpoint or response shape changed.** Every test and runtime check stubs the web-push sender; no real push service was contacted (the inspector's one accidental call to `fcm.googleapis.com` is not repeated: unit tests inject a fake client, and the runtime checks replace `sender.client`).

## M1: VAPID misconfiguration can no longer destroy subscriptions
- **Real key-pair check at boot.** `validateVapidKeys` now derives the public key from the private key (P-256 ECDH) and compares it with `VAPID_PUBLIC_KEY`, in addition to the length/format checks. A mismatched pair disables push with a loud `logger.error` (`... public key does not match the private key`) instead of booting "enabled" and getting 401/403 from every push service.
- **Rejections are not the device's fault.** 400/401/403/413 (and oversized payloads) are returned as `rejected: true` and are **not** counted toward revocation. A 429 (the push service rate-limiting us) is not counted either. Only network errors and 5xx count, and the revocation threshold is raised from 5 to **10** consecutive failures. 404/410 still revoke immediately. 401/403 produce one rate-limited (1/min) `ALERT` log that says subscriptions are not being revoked and to check the VAPID values on every instance.
- **No revocation on undecryptable rows, plus a circuit breaker.** A row that cannot be decrypted is skipped, never revoked. `PushCryptoService` logs a clear, rate-limited operator error and runs a breaker: 10 decryption failures within 5 minutes trip it, push sending pauses for 10 minutes (`crypto_error`, VIP-expiring falls back to e-mail) with an `ALERT` saying no subscriptions were revoked, then it resets itself.

## M2: dedicated `PUSH_ENCRYPTION_KEY`
- New env var (name only in `.env.example` and the schema): `PUSH_ENCRYPTION_KEY`, >= 32 chars (`openssl rand -base64 48`). It is **required for push to be enabled**: without it push stays disabled with an error log; in production, configuring VAPID without it **fails boot** (env validation).
- Ciphertexts now carry a version prefix: new writes are **`v2`** (key derived from `PUSH_ENCRYPTION_KEY`, independent of VAPID); **`v1`** rows (derived from `VAPID_PRIVATE_KEY`) remain readable as long as the VAPID private key is still configured, so existing data keeps working with no downtime.
- `npm run push:reencrypt` (dry run) / `npm run push:reencrypt -- --apply` upgrades v1 rows to v2: batched, one short transaction per batch, verifies every new ciphertext by decrypting it before writing, idempotent, and leaves undecryptable rows untouched (reported, never deleted or revoked). After it reports no remaining v1 rows, the VAPID pair no longer protects stored data.
- **Correction of an earlier claim:** the earlier text said "rotating VAPID costs nothing" because stored data became unreadable exactly when it became useless. That was wrong in practice: with the old design a half-rotated or mistyped VAPID key could make every row unreadable, and (before M1) that led to mass revocation. Rotating the VAPID pair **always** invalidates browser subscriptions (the browser's `applicationServerKey` no longer matches) and users must re-subscribe; with `PUSH_ENCRYPTION_KEY` and `push:reencrypt` the stored data is no longer coupled to that rotation.

## Low items
- **Fair scans (L5).** The kickoff and streak scans are now `ORDER BY` id with keyset paging (up to 20 pages of 1000 per tick) and exclude already-finished work with `NOT EXISTS` on the dedupe log (`sent`, or `failed` after 3 attempts), so users already notified no longer fill the batch and nobody starves behind a `LIMIT`.
- **Atomic device cap (L7).** `subscribe` runs the upsert and the "keep newest 5" trim in one transaction that first locks the user row (`SELECT ... FOR UPDATE`): the cap can no longer be exceeded, even transiently.
- **One timezone basis for the streak nudge (L6).** Streaks reset at UTC midnight, so both the "at risk" test (last check-in = UTC-yesterday) and the send window now use UTC: **18:00-20:59 UTC**, i.e. 3-6 hours before the actual reset, for everyone. The user's own timezone is used for exactly one thing: quiet hours. (This replaces the earlier "local 18:00-21:00" gate.)
- **Expired-VIP push retry (L9).** A new hourly job (`retryVipExpired`, :25, advisory-locked) re-selects subscriptions that expired in the last 24 hours for users who are not VIP again, who have a live device and no sent push yet. A quiet-hours skip never claims the dedupe key, so the push goes out when the window opens.
- **Smaller duplicate window (L8).** The claim row is written before sending (as before) and is now flipped to `sent` as soon as the first device accepts; the final bookkeeping update is retried and never throws (a DB error there no longer turns a delivered push into "failed", which used to invite a retry). A stale `pending` claim becomes re-claimable after 60 minutes instead of 15.
- **Swagger (L10).** The notification endpoints document 400/401/403/429/503 where they apply.
- **`PUSH_EXTRA_ENDPOINT_SUFFIXES` (L2).** Entries must be registrable-looking domains (at least two labels); bare TLDs (`com`) and well-known public/shared-hosting suffixes (`co.uk`, `github.io`, `herokuapp.com`, `amazonaws.com`, ...) are rejected at boot and ignored defensively by the config accessor. The reproduced exploit (`com` allowing `https://evil.com`) now fails.

## Regression tests (all with a stubbed sender; none can reach a push service)
`push-sender.service.spec.ts` (real-key mismatch, missing encryption key, rejection flags, rate-limited alert), `push-crypto.service.spec.ts` (v2 round trip, v1 fallback, never writes v1, VAPID rotation behaviour, breaker trip/window/reset, re-encrypt script: dry run, apply, idempotent, undecryptable untouched), `notifications.service.spec.ts` (no revocation on 4xx/429/decrypt failure, breaker pauses sending, transactional cap with row lock, early `sent` flip, DB error on bookkeeping, 60-minute reclaim), `notification-triggers.service.spec.ts` (ordering, keyset paging, 20-page bound, UTC nudge window, expired-VIP retry), `push-review.spec.ts` (suffix hardening, `PUSH_ENCRYPTION_KEY` validation, Swagger error responses).

---

# Performance at scale

Raw results (small files only): `C:\Users\papon\OneDrive\Desktop\success-project-test-artifacts\misc\perf-scale\` - `before.jsonl`, `after.jsonl`, `before-after.md` (all 32 scenarios x 10/50/200 connections), `explain-before.md`, `explain-after.md`.

## Method

- **Scratch DB only** (`perf_scratch_a`, created and dropped by this task; no other database was touched). Dummy secrets, `NODE_ENV=test`, email/gateway/push all disabled, and a preloaded stub blocked every outbound HTTP call (payments initialize got a canned gateway response; the web push sender never ran).
- **Seed**: 50,000 users, 200,300 tips over 80 leagues, 500,000 predictions, 1,000,000 ledger rows, 28,952 subscriptions + transactions, 100,000 push subscriptions, 40,000 refresh tokens, 20,000 notification preferences.
- **Load**: the built server (`node dist/main`, one process) driven by a dependency-free HTTP load generator on the SAME machine (client, server and Postgres share the CPU, so absolute numbers are conservative). 8 s per scenario at 10/50/200 keep-alive connections; per-request random `X-Forwarded-For` (server runs `TRUST_PROXY_HOPS=1`) so per-IP throttles do not mask capacity. Exact p50/p95/p99, throughput, error rate and RSS per run.
- **DB evidence**: `EXPLAIN (ANALYZE, BUFFERS)` of every hot query before/after; `pg_stat_activity` for pool state. `pg_stat_statements` is installed but not in `shared_preload_libraries` on this server, so it could not be used.

## Findings and fixes (API shapes unchanged)

1. **Auth lookup dominated CPU.** Every authenticated request spent ~4-5 ms in `findById` (TypeORM relation hydration) against 0.6 ms of DB time, capping all authenticated endpoints at ~150 req/s per process. New `UsersService.findAuthUser` does the same read in one statement and builds the same `User`/`Role` instances. No cache, so role / tokenVersion / VIP changes apply to the very next request. Unknown or malformed ids now give 401 (previously 404 / 500).
2. **Tips feed.** TypeORM `skip/take` with a creator join (the slow "distinct ids" two-step query) plus an uncached `COUNT`; the VIP feed was not cacheable. Now: `limit/offset` with no join (creator still exposed as `createdBy: {id}`, from a new read-only `created_by` column), tier-keyed cache for every tier, count cached separately (60 s), tip detail cached (30 s; entitlement is re-checked on every request after the cache; writes invalidate through the existing version key).
3. **Admin users list/search**: join + `skip/take` and `ILIKE '%x%'` seq scans. Page query without join, parallel count, roles loaded for the page ids only, trigram indexes.
4. **My predictions list**: `limit/offset` with a deterministic `p.id` tiebreak.
5. **Leaderboard**: uncached COUNT per page view and N identical loads for a burst on the same uncached page. Board size cached 30 s, count and rows run in parallel, concurrent misses coalesced.
6. **Refresh rotation** ran SERIALIZABLE on top of the row lock, so rotations of different tokens aborted each other (409s: 21-25 per run before, 0 after). Now default isolation + `FOR UPDATE`; same-token races still serialise (the second sees the spent row and takes the reuse path).
7. **Health probes failed under load.** `/health/live` and `/health/ready` returned 503 once V8's lazily grown heap passed a fixed 300 MB (5,441 failed probes in the baseline), which would have an orchestrator restart healthy pods at peak. Thresholds are now relative to V8's real heap limit (90% heap, RSS 1.25x).
8. **Indexes** (new migration `1795400000000-PerformanceIndexes`; verified no schema drift: `migration:generate` reports no changes on a freshly migrated scratch DB, and revert + re-run works): trigram GIN on `tips.league`, `users.email`, `users.phoneNumber` (needs `pg_trgm`; creation is best-effort and skipped with a NOTICE if the DB user cannot create extensions; declared on the entities with `synchronize: false`), partial `subscriptions("graceEndsAt") WHERE status = 'expired'`, and `points_ledger_entries("createdAt")`.

DB-side (best of 3, ms): league+status COUNT 149 -> 39; admin search 70 -> 0.8; VIP-expired retry scan 72 -> 0.03; weekly leaderboard rebuild 410 -> 0.03; monthly rebuild 408 -> 124; tips statistics group-by 117 -> 58 (cached anyway). Every per-user PK/index query was already under 0.2 ms: the database was never the bottleneck for authenticated reads. Pool: 10 connections sufficed (idle between bursts); the limit is single-process Node CPU, so scale horizontally (more instances; Redis cache is already supported for that).

## Results at 50 connections (full tables in `before-after.md`)

| Scenario | rps before -> after | p95 ms before -> after |
|---|---|---|
| tips feed anon p1 (cached) | 340 -> 499 | 234 -> 182 |
| tips feed deep pages | 29 -> 221 | 3175 -> 568 |
| tips feed league+status | 28 -> 340 | 4715 -> 401 |
| tips feed VIP user | 15 -> 127 | 3584 -> 656 |
| tip detail (free) | 345 -> 863 | 266 -> 92 |
| tips statistics | 583 -> 1057 | 178 -> 56 |
| leaderboard all-time p1 | 612 -> 699 | 142 -> 127 |
| leaderboard deep + my rank | 86 -> 273 | 1872 -> 302 |
| leaderboard monthly | 260 -> 362 | 343 -> 173 |
| predictions list | 153 -> 208 | 567 -> 476 |
| users/me | 93 -> 225 | 857 -> 402 |
| my transactions | 88 -> 181 | 1148 -> 439 |
| admin users list | 50 -> 119 | 1393 -> 687 |
| admin users search | 19 -> 130 | 3069 -> 619 |
| health | 722 -> 1031 (1,559 503s -> 0) | 130 -> 81 |

## Targets: met and not met

Met at 50 connections (p95): plans, tip detail, tips statistics, leaderboard all-time p1 and monthly, me/stats, me/streaks, health. **Not met** on this single machine: tips feed (p95 166-656 ms), most other authenticated reads (p95 ~270-480 ms, was 420-1150), admin lists, payments initialize (722 ms), login. Cause: one Node process at ~4 ms CPU per authenticated request with the load generator and Postgres on the same CPU (~200-250 rps authenticated, ~500-1000 rps cached), so 50 simultaneous requests queue ~200 ms. Login is bcrypt cost 12 on libuv's 4-thread pool: ~10 logins/s per process by design (raise `UV_THREADPOOL_SIZE` / add instances for login bursts; do not lower the cost).

## Caveats

- **Memory**: RSS grew from ~150 MB to ~2.4 GB over the whole mixed run, but it is lazy V8 heap growth, not a leak: a 120 s / 34k-request soak with `--max-old-space-size=200` plateaued at ~245 MB with zero errors or OOM.
- One transient burst of 176 HTTP 500s (`pg-pool: timeout exceeded when trying to connect`, 10 s `connectionTimeoutMillis`) hit the first 200-connection refresh run after the isolation change. Two repeats of that phase (including a 50 -> 200 back-to-back) were clean. Root cause not identified (all rotation queries run on the transaction's own connection, so it is not a self-deadlock); worth watching in production.
- Refresh scenario tokens are single-use: the first "after" refresh run re-presented tokens the baseline had already spent (403 reuse detection firing correctly), so refresh was re-run on an unused token window.
- Not testable here: multi-instance contention and Redis cache behaviour, production hardware, real network latency, real push delivery, real payment gateway latency, `pg_stat_statements`.

# Final-inspection fixes

Follows `BACKEND_FINAL_INSPECTION.md`. Verified on a scratch Postgres (`bkfix_a`, dropped afterwards), built to a temp outDir, dummy secrets, nothing external contacted. Raw numbers: `success-project-test-artifacts\misc\final-inspection-fixes-results.md`.

**Index migration (inspection item M3): deliberately not changed.** There is no live database yet, so `PerformanceIndexes` stays a normal transactional migration. **Run it in a quiet window** (`npm run migration:run:prod`): its plain `CREATE INDEX` statements take a SHARE lock, so writes to `points_ledger_entries`, `tips`, `users` and `subscriptions` wait while each index builds (the GIN trigram builds are the slowest). Once real traffic exists, any further index migration should use `transaction = false` with `CREATE INDEX CONCURRENTLY IF NOT EXISTS`. If a concurrent build is ever interrupted it leaves an INVALID index: find it with `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;`, `DROP INDEX CONCURRENTLY` it, then retry.

## Pool exhaustion (M2)

- **503, not 500.** `AllExceptionsFilter` maps pg-pool's acquire timeout (`timeout exceeded when trying to connect`), the driver connection timeout and SQLSTATE 53300 / 57P03 to `503 {"message":"Service temporarily busy, please retry shortly"}` with `Retry-After: 2`. No driver text reaches the client; the server logs one warn line per shed request (no stack). Tested (`all-exceptions.filter.spec.ts`) and proven end to end: pool 2 / 500 ms under 800 connections gave 17,742 x 503 (all with `Retry-After`), 0 x 500.
- **Shorter connection hold time.** `TokenService.rotate` went from 8-9 round trips to 5 statements: `BEGIN`; one statement that share-locks the user row (user id derived from the token hash in a subquery, no separate probe); one statement that locks the token row (`FOR UPDATE OF rt`) and reads the user + roles (lateral `json_agg`, no TypeORM hydration); one CTE that inserts the successor and retires the old row (`replacedById` from `RETURNING`); `COMMIT`. Lock order is unchanged (user row, then token row) and so is the inspector's race fix. Re-proved: refresh vs logout-all 0 / 40 surviving sessions, 50 parallel same-token refreshes = 1 x 200 + 49 x 403.
- **800 concurrent refresh chains, HTTP 5xx:** before 127 x 500 (inspector, pool 10 / 10 s); after 0 (pool 20 / 5 s, 306 rps vs ~110) and 0 even with the old pool settings (292 rps).
- **Config.** `DB_POOL_SIZE` default is now **20** (was 10); new `DB_CONNECTION_TIMEOUT_MS` (default 5000, was a fixed 10 s): fail fast and shed rather than queue.
- **Sizing guidance** (also in `.env.example`): `DB_POOL_SIZE x instances` must stay well below Postgres `max_connections` (default 100) minus ~10 for migrations / admin / monitoring (100 connections, 4 instances -> 20 each). More than ~2x the DB server's CPU cores only queues inside Postgres. Use PgBouncer (transaction mode) before adding instances beyond that. Put a rate or concurrency limit in front of the API for sustained overload; 503 + `Retry-After` is the last line of defence, not the plan.

## push:reencrypt compare-and-swap (L3)

The UPDATE now also requires `endpointEnc`, `p256dhEnc` and `authEnc` to still equal the values that were read. A row changed in between (user re-subscribed) is skipped and counted as `changed since read`; its newer value is never overwritten and the script says to re-run `--apply`. Dry run is still the default and the script is still idempotent. Test added (`push-crypto.service.spec.ts`).

## Node heap limit (L2)

Documented in `.env.example` and here as a deployment note: set `NODE_OPTIONS=--max-old-space-size=<MB>` in the container spec (it cannot come from `.env`), about **75% of the container memory** (1 GiB container -> 768). `/health/live` fails at heap > 90% of that limit and `/health/ready` also at RSS > 125% of it (about 94% of a container sized at limit / 0.75), so the probes fire before the OOM killer only when the limit matches the container. No new knobs: the thresholds already read V8's actual limit.

## Dead placeholders removed

Confirmed 0-byte / skipped-placeholder and unreferenced (not in `email.module.ts` / `role.module.ts`, route-posture, Swagger): deleted `src/email/email.controller.ts`, `src/email/email.controller.spec.ts`, `src/role/role.controller.ts`, `src/role/role.controller.spec.ts`.

# Auth rate limits behind shared (carrier-grade NAT) IPs

Trigger: frontend inspection noted `POST /auth/refresh` allowed 20 requests/min per IP while most users sit behind mobile-carrier NAT (hundreds of subscribers per public IP). Assessment: worse than reported. ALL three global tiers apply to every route, so overriding only `default` left the global `short` tier (10 requests / 10 s per IP) capping every route, including refresh, regardless of the route number. Fixed and proven with real `ThrottlerGuard` + storage in `src/auth/refresh-throttle.spec.ts`.

**Refresh (`REFRESH_LIMITS` in `common/throttler.config.ts`)**, sized for ~500 active users per IP, each refreshing about every 15 min (~33/min steady, ~3x bursts):
- Per IP: 100 / 10 s, 300 / min, 3000 / h (all three tiers overridden; `generateKey` puts the `default` counter on a known key).
- Failures weigh more: an unknown/expired/reused token (401/403) adds `REFRESH_FAILURE_WEIGHT - 1` = 4 extra hits to the same counter, so one IP gets 60 bad tokens per minute (not 300) before a 429. Server errors (5xx, pool 503) are never charged. Trade-off: someone on the same NAT can deliberately burn that budget and block neighbours' refresh for up to 60 s; access tokens (15 min) outlive that, so users are not logged out.
- Token-level: one refresh token (SHA-256 of it, so the raw value is never stored) may be presented 10 times / min from any IP (`KeyedRateLimiter`); not evadable by IP or header changes. Tokens are single-use, so legitimate clients use 1-3.
- Only the trusted-proxy IP (`req.ip` with `TRUST_PROXY_HOPS`) is used; tests show a spoofed `X-Forwarded-For` does not evade the limit when no proxy is trusted.

**Retry-After:** every 429 now carries a standard `Retry-After`. The library only sets it for the unnamed tier (`short`/`long` tiers emit `Retry-After-short`/`-long`, which no client reads); the global filter promotes the longest wait, and token-limit 429s use their exact remaining window. 503 pool exhaustion keeps `Retry-After: 2` (tested).

**Other auth routes (per IP, was -> now) and why:**

| Route | Was | Now | Reason |
|---|---|---|---|
| login | 8/min | 30/min, 20/10 s | A shared IP routinely has >8 logins/min. Guessing one account is stopped by the per-account lockout; bcrypt already caps a process at ~10 logins/s. |
| register | 5/min | 15/min, 100/h | Sign-up campaigns; the hourly cap keeps bots at ~2/min sustained. |
| forgot-password | 3/h | 20/h + 3/h per target e-mail | 3/h meant 3 users per carrier could reset per hour. Mail-bombing is now bounded per address (hash key, silent generic reply, no enumeration signal). |
| reset-password | 5/h | 20/h | Needs a valid emailed single-use token. |
| verify-email | 10/h | 30/h | Needs a valid emailed token. |
| resend-verification | 3/h | 10/h + 3/h per user (429) | Per-user cap does the real work. |
| change-password | 5/min | unchanged | Needs the current password; rare. |

Limits are per instance (in-memory storage); for multi-instance deployments plug a shared throttler storage (Redis) in `ThrottlerModule`: `KeyedRateLimiter` uses the same storage, so it is covered too.

# Korapay webhook (verified against the official docs)

Source: https://developers.korapay.com/docs/webhooks (read directly). `x-korapay-signature` is the **hex HMAC-SHA256 of ONLY the `data` object, keyed with your Korapay SECRET KEY** (Node sample: `createHmac('sha256', secretKey).update(JSON.stringify(req.body.data)).digest('hex')`). The old code hashed the whole raw body with `KORA_WEBHOOK_SECRET`, so every genuine Korapay webhook would have been rejected.

- `KoraGateway.handleWebhook` now verifies `HMAC-SHA256(KORA_SECRET_KEY, JSON.stringify(parsed.data))`, hex, constant-time compare. Unsigned, non-JSON, or `data`-less bodies are rejected (400). The raw-body route, the amount/currency-vs-ledger checks, idempotency and 503-on-transient behaviour are unchanged.
- **`KORA_WEBHOOK_SECRET` is no longer used or required** (Korapay has no separate webhook secret). The production "all or none" check now needs only `KORA_SECRET_KEY` + `KORA_PUBLIC_KEY`; an old `KORA_WEBHOOK_SECRET` in `.env` is still accepted and ignored, so boot is not broken.
- **Precision caveat**: verification re-serialises the parsed `data` like Korapay's sample, so it only matches while `JSON.stringify(JSON.parse(x))` round-trips (numbers are re-printed in shortest form; `10.50` becomes `10.5`). A mismatch fails closed (400), never open. Covered by a test. A Korapay sandbox webhook is the final proof before go-live.
- Removed the "best guess, verify before enabling" caveats above. Tests: documented-way signature passes; whole-raw-body signature fails; tampered amount fails; wrong key fails; missing data / bad JSON fail; precision fail-closed case.

**NOWPayments re-check:** we recursively sort keys and HMAC-SHA512 the compact JSON with the IPN secret against `x-nowpayments-sig`, which matches their guide/SDK; their short Node sample sorts only the top level. A new test with a nested `fee` object proves nested sorting is verified and a top-level-only signature is rejected. A sandbox IPN remains the final proof.


# Dependency audit (production deps)

`npm audit --omit=dev`: **before 6** (1 critical: `cross-spawn`; moderate: `semver`, `uuid`, `glob`, `minimatch`, `typeorm`), **after 3** (moderate only). I ran `npm audit fix` without `--force`. Only `package-lock.json` changed (cross-spawn 7.1.2, semver 7.8.6, uuid 13.0.2). `package.json` is unchanged and `web-push` stays pinned at 3.6.7 (4.x is ESM-only and breaks Jest).

Left on purpose (the fix is `typeorm@1.x`, a semver-major upgrade):

| Package | Advisory | Reachable here? |
|---|---|---|
| `glob` (nested under typeorm) | GHSA-3g3m-2fjr-6pw4 (AbortSignal bypass), GHSA-c6wh-w8c3-cv3g (absolute `ignore` with braces in root) | No. TypeORM uses it only to expand our own constant migration/entity paths at boot and in the CLI. No user input, no AbortSignal, no `ignore`. |
| `minimatch` (nested under typeorm) | GHSA-g3hv-75wg-m249 (ReDoS via pattern), GHSA-c859-jr93-m5j4 (`escape()` mismatch) | No. The patterns are the same constants, never request data. |
| `typeorm` | flagged only because it depends on the two above | Same. Upgrade to TypeORM 1.x as a planned migration with a full regression run. |

The dev-tool tree (`@swc/cli`, jest, eslint) has further moderate/high advisories that are not shipped in the production image (`npm prune --omit=dev`). Re-verified afterwards: lint, `tsc --noEmit` and the full test suite pass. A compiled boot (temp outDir) with push enabled using throwaway VAPID and encryption keys gave ready 200, `/notifications/config` enabled with the public key served, Swagger 200, 0 errors, and no key in the logs.

# Deploying to DigitalOcean

Target: **App Platform** (managed containers) + **DigitalOcean Managed PostgreSQL**. The frontend stays on Cloudflare Pages. Files: `Dockerfile`, `.dockerignore`, `.do/app.yaml`, `src/database/scripts/predeploy-migrate.ts` (+ spec), npm script `migration:deploy`. Nothing was deployed and no DigitalOcean API was called; no secret is in any file.

**Verified locally:** the release-phase migration script and a production-mode boot, from a temp build against scratch DB `bkdo_a` (dropped). On a legacy-shaped DB the script refused with exit 3 and left the DB untouched. On a fresh DB it applied all 4 migrations in one transaction (exit 0), and a re-run was a no-op. Booting with `NODE_ENV=production` and the app spec's variable set gave live 200, ready 200, Swagger off, CORS allowing the Pages origin, "Trusting 1 reverse proxy hop", and no errors or secret in the logs. **The Docker image itself was NOT built here:** the Docker CLI is installed but the Docker Desktop engine was not running, and I did not start it. Before relying on it, run `docker build -t success-api .` once (or let App Platform build it; the build log will show any problem).

## What the files do
- **Dockerfile**: multi-stage `node:22-bookworm-slim` (the Node version all tests ran on). It runs `npm ci` (keeps `.npmrc`), `nest build` (applies the Swagger plugin) and `npm prune --omit=dev`. The runtime image runs as the non-root `node` user with `NODE_ENV=production`, `PORT=8080` and `NODE_OPTIONS=--max-old-space-size=768` (for a 1 GiB instance; override per size). `HEALTHCHECK` hits `/api/health/live` using node (no curl). Exec-form `CMD` makes SIGTERM drain requests on redeploy.
- **.dockerignore**: excludes `.env*` (except the example), `node_modules`, `dist`, coverage, tests and specs, `.git`, docs.
- **.do/app.yaml**:
  - Web service built from the Dockerfile. Readiness is `/api/health/ready` (DB, cache, memory) and liveness is `/api/health/live` (process only), so a DB outage pulls the instance from traffic without restart-looping it.
  - A PRE_DEPLOY job and an attached managed Postgres cluster.
  - Every variable is listed; secrets are `type: SECRET` with no value.
- **PRE_DEPLOY job** = `node dist/database/scripts/predeploy-migrate.js`. On a fresh or already-migrated DB it applies pending migrations in one transaction (all or nothing). On the **legacy schema** (tables but no `typeorm_migrations`) it refuses, changes nothing and exits 3, so the deploy aborts and the old release keeps serving. The one-time legacy cutover is therefore always manual (section 5), never automatic.

## Settings that matter
- **Database connection**: use the discrete `${db.HOSTNAME}` / `${db.PORT}` / `${db.USERNAME}` / `${db.PASSWORD}` / `${db.DATABASE}` bindings plus `DB_SSL=true`, `DB_SSL_CA=${db.CA_CERT}` and `DB_SSL_REJECT_UNAUTHORIZED=true`. Do not use `${db.DATABASE_URL}`: its `sslmode=require` overrides the CA pinning inside the pg driver.
- **Pool size**: DO Managed Postgres allows about 22 client connections on the 1 GiB plan (about 47 on 2 GiB, about 97 on 4 GiB; check the plan page). During a deploy, App Platform runs old and new instances side by side, plus the job. Keep `instances x 2 x DB_POOL_SIZE + job (2) + ~3 admin` under the limit, which gives `DB_POOL_SIZE=8` for 1 instance on 1 GiB.
- **DO connection pools (PgBouncer)**: use **session** mode only, or connect directly. Transaction mode breaks the session-level advisory locks the crons use (leaderboard rebuild, subscription expiry, push triggers).
- **TRUST_PROXY_HOPS**:
  - `1` for App Platform's edge, with the API reached on `*.ondigitalocean.app` or a custom domain set to **DNS only** (grey cloud) in Cloudflare. This is recommended: App Platform already terminates TLS at its own CDN edge.
  - `2` only if the API domain is **proxied** (orange cloud).
  - Verify after the first login: `GET /api/auth/sessions` must show your real public IP. If it shows a DO or Cloudflare address, the value is too low; if it shows whatever you put in a spoofed `X-Forwarded-For`, it is too high.
- **CORS / URLs**: `FRONTEND_URL` is the exact Cloudflare Pages origin (`https://<project>.pages.dev` or your custom domain; extra origins go in `CORS_ADDITIONAL_ORIGINS`). `BACKEND_URL` is the public API base, used in payment callback and webhook URLs.
- **Instances**: 1 instance until `REDIS_URL` is set (DO Managed Caching / Valkey). Without it, cache, rate limits and the email quota are per instance. Pair `NODE_OPTIONS` with the instance size: 512 MiB -> 384, 1 GiB -> 768, 2 GiB -> 1536.

## Step by step (first deployment)
1. **Create the database**: Databases -> Create -> PostgreSQL 16, same region as the app (e.g. FRA1), 1 GiB plan or larger. Under Users & Databases, add database `success` and user `success_app`. Under Trusted Sources, add the app once it exists, which restricts the DB to App Platform.
2. **Move the data** (once). The current data is presumably on Render Postgres:
   - Put the Render API in maintenance or stop it, so no writes are lost.
   - `pg_dump --format=custom --no-owner --no-privileges "<Render EXTERNAL connection URL>" -f render.dump` (Render dashboard -> database -> Connect -> External).
   - Make a **scratch** DO database and restore into it first: `pg_restore --no-owner --no-privileges -d "<DO connection URL with sslmode=require>" render.dump`.
   - On that copy, run the **section 5 cutover** (UTC fingerprint, `scripts/existing-db-delta.sql`, mark `InitialSchema` applied, release migrations (three), drift check, mandatory VIP backfill). Compare the fingerprints.
   - Repeat the same steps on the real `success` database. If Render's DB already has `typeorm_migrations` (it was migrated before), skip the manual cutover: the PRE_DEPLOY job will just apply what is pending.
   - If the Render database is unreachable or empty, start fresh: the job creates the full schema.
3. **Create the app**: Apps -> Create App -> GitHub `brandford7/success-project-backend`, branch `main` -> Edit App Spec -> paste `.do/app.yaml`. Set region and `cluster_name`/`db_name`/`db_user`, then fill every SECRET in Settings -> Environment Variables. Generate `JWT_SECRET` with `openssl rand -base64 48`. Keep the VAPID and push keys from your current environment, or push subscriptions stay unreadable.
4. **First deploy**: watch the `migrate` job log. "Applied N migration(s)" or "No pending migrations" is good. "REFUSING TO MIGRATE" means step 2's cutover was not done on this database. When the service shows Healthy, `GET https://<app>.ondigitalocean.app/api/health/ready` must return 200.
5. **Domain / SSL**: Settings -> Domains -> add `api.<yourdomain>`. In Cloudflare DNS, create the CNAME to the `ondigitalocean.app` host as **DNS only**. DO issues and renews the certificate. Then set `BACKEND_URL` to that domain and redeploy. Point the frontend's API base URL (Cloudflare Pages env var) at it and rebuild Pages.
6. **Webhooks** (dashboards, test mode first):
   - Paystack: `https://api.<domain>/api/payments/webhook/paystack`.
   - Korapay: `.../webhook/kora`. The signature uses `KORA_SECRET_KEY`.
   - NOWPayments IPN: `.../webhook/crypto`, with the IPN secret = `NOWPAYMENTS_IPN_SECRET`.
   - Send one sandbox event from each gateway and confirm a 200 and a ledger row.
7. **Checks**: log in and confirm the sessions IP (TRUST_PROXY_HOPS); run a refresh; make a test purchase in sandbox; send a push to yourself (`POST /api/notifications/test`).

## Rollback and backups
- **App rollback**: App Platform -> Deployments -> pick the previous deployment -> Rollback (instant, image-based). Migrations are additive, so the previous release runs on the newer schema. For a bad migration, `migration:revert` runs from a one-off console (`npx typeorm -d dist/database/data-source.js migration:revert`), but restore-from-backup is the safe path for data.
- **Database**: Managed Postgres takes daily backups with 7-day point-in-time recovery. Restore creates a NEW cluster: point the bindings at it. Take a manual `pg_dump` before the cutover and before any risky release.
- **Render**: keep the Render database (read-only, untouched) until the DO app has run cleanly for a few days. It is the fallback for the data move.

## On a Droplet instead (differences)
- Run the same image yourself: `docker build`, then `docker run -d --restart unless-stopped --env-file /etc/success-api.env -p 127.0.0.1:8080:8080 success-api`, behind nginx or Caddy for TLS (Let's Encrypt). Set `TRUST_PROXY_HOPS=1` for that proxy, or 2 if Cloudflare orange cloud is also in front.
- There is no PRE_DEPLOY job: run `docker run --rm --env-file ... success-api node dist/database/scripts/predeploy-migrate.js` before swapping containers. Health checks, restarts, log shipping, OS patching, firewall (allow only 80/443/SSH) and zero-downtime swaps are yours to set up.
- Managed Postgres works the same (add the Droplet as a Trusted Source). Set `NODE_OPTIONS` to about 75% of the memory you give the container (`--memory`).

# Legacy-migration rehearsal fixes

From `success-project-test-artifacts\misc\migration-rehearsal\MIGRATION_REHEARSAL.md` (a rehearsal on a copy of the real dev DB):
- **Blocker fixed two ways.** (a) Section 5 is rewritten around the reviewed `scripts/existing-db-delta.sql`, which excludes everything a later migration creates. (b) `WebPushNotifications` and `PerformanceIndexes` are idempotent: `IF NOT EXISTS` on tables and indexes, a `duplicate_object` guard on enums, a `pg_constraint` check on FKs, and `IF EXISTS` on the PerformanceIndexes drops. The resulting schema is unchanged.
- **Migration timeout.** The CLI / release-job data source uses `MIGRATION_STATEMENT_TIMEOUT_MS` (default `0` = none) instead of the app's 15 s `DB_STATEMENT_TIMEOUT_MS`. Verified: `show statement_timeout` on the CLI connection returns `0`.
- **Doc corrections.** Section 5 now says that three migrations run after marking `InitialSchema`. It compares fingerprints as UTC epochs, explains that TypeORM's "No changes" drift result exits with code 1, says to stop the app during the conversions, and says to confirm both the old DB's and the old app server's time zone.
- **VIP backfill.** Clearing stale flags (step 4) is mandatory. The script still ends in `ROLLBACK` by default and is idempotent.

Verified on scratch DBs (`bkfix_*`, restored from the dev backup, all dropped):
- **Fresh DB:** 4 migrations applied, no drift. A revert of two migrations followed by a re-run gave no drift.
- **Legacy path with the repo script:** the delta applied cleanly and the users fingerprint was unchanged. 3 migrations were applied and the tips fingerprint was unchanged (only a `+00` display suffix appeared). No drift.
- **Backfill on that legacy copy:** the `ROLLBACK` run reported 1 migrated / 1 stale and persisted nothing. Two `COMMIT` runs gave 1 VIP flag, 1 live subscription and 0 duplicates.
- **Legacy path where the delta also pre-created the 15 web-push/perf objects:** the migrations now succeed (this was the rehearsal's failure), with no drift.

# Testing crypto in the NOWPayments sandbox

`crypto.gateway.ts` no longer hard-codes the live API. A new optional variable, `NOWPAYMENTS_BASE_URL`, chooses the API:
- unset: live, `https://api.nowpayments.io/v1`;
- `https://api-sandbox.nowpayments.io/v1`: the sandbox.

**Allowlisted:** env validation accepts only those two exact values (a trailing slash is tolerated). `http://`, look-alike hosts, `user@host` tricks, other paths and IP addresses all fail boot, because the API key is sent to this URL (SSRF / key-leak guard). Tests are in `crypto-sandbox.spec.ts`. The sandbox host answered `GET /v1/status` with 200 when checked. I could not open NOWPayments' own sandbox help page (it was 404/403 to automated fetches), so the dashboard steps below come from their API references and integrations; confirm the menu names in your account.

**Already correct, now tested:**
- The invoice's `ipn_callback_url` is `${BACKEND_URL}/api/payments/webhook/crypto`, so a temporary tunnel URL works.
- `success_url` is `${FRONTEND_URL}/vip/callback?gateway=crypto&reference=<ref>`, which exists in `frontend/app/pages/vip/callback.vue`.
- `cancel_url` is `${FRONTEND_URL}/vip/pricing`, which also exists.

**Steps**
1. **Sandbox account.** Sign up at the NOWPayments **sandbox** dashboard (`account-sandbox.nowpayments.io`, separate from your live account). Create a sandbox API key (Settings -> API keys; some accounts have to request it from support). Generate the **IPN secret** (Settings -> Payments / Store settings -> Instant payment notifications). Sandbox keys work only against the sandbox API, and live keys only against live.
2. **Backend env (local or a test deployment, never production):**
   - `NOWPAYMENTS_BASE_URL=https://api-sandbox.nowpayments.io/v1`
   - `NOWPAYMENTS_API_KEY=<sandbox key>`
   - `NOWPAYMENTS_IPN_SECRET=<sandbox IPN secret>`
   - `NOWPAYMENTS_PUBLIC_KEY=<sandbox public key>`
   - `FRONTEND_URL` = where you will open the app.
3. **Make the IPN reachable.** NOWPayments must be able to POST to your backend, and `localhost` is not reachable from the internet. Run a tunnel to the backend port (e.g. `cloudflared tunnel --url http://localhost:<port>` or `ngrok http <port>`) and set `BACKEND_URL=https://<tunnel host>`. Restart the backend so new invoices carry that IPN URL. With the API on DigitalOcean, `BACKEND_URL` is simply its public URL. If `TRUST_PROXY_HOPS` is 0 locally, the tunnel's IP is used for rate limits, which is fine for testing.
4. **Use a GHS plan priced at or above the $5 NOWPayments minimum** after conversion. Choose **Crypto** at checkout. The API returns the sandbox `invoice_url` and the browser goes there.
5. **Pay in the sandbox.** The sandbox simulates the payment (no real funds). Pick the outcome that ends in **`finished`**: only `finished` activates VIP. `partially_paid` and other states are ignored by design, and an underpaid `finished` fails the amount check.
6. **What success looks like:**
   1. The backend log shows the webhook accepted (no "signature mismatch").
   2. One row in `transactions` (status `succeeded`) and an `active` row in `subscriptions` for the user.
   3. `GET /api/subscriptions/me` shows the plan.
   4. The return to `/vip/callback?gateway=crypto&reference=...` calls `GET /api/payments/verify`, which answers `verified: true` from the ledger. If the IPN has not arrived yet it says "pending"; retry after a minute.

   A replayed IPN changes nothing (idempotent).
7. **Troubleshooting:**
   - "Invalid webhook signature": the IPN secret is not the sandbox one, or a proxy altered the body.
   - No webhook at all: `BACKEND_URL` is not your tunnel, or the tunnel is down. Check the IPN history in the sandbox dashboard.
   - "Crypto payments are not configured": the key or secret is unset.
8. **Before going live:** remove `NOWPAYMENTS_BASE_URL` (or set the live URL), switch to the live key and IPN secret, set `BACKEND_URL` to the production API, and run one small real payment.

# Design-critique fixes (entitlement in grace, leaderboard ties, sessions)

- **M4: VIP access during grace.** `src/subscriptions/entitlement.ts` is now the single rule: access = a live subscription (`active`, or `past_due` inside its grace window) with `now < graceEndsAt ?? currentPeriodEnd`.
  - The per-request auth lookup (and refresh rotation) loads the live subscription in the same statement (lateral join on `uq_subscriptions_one_live_per_user`), and `User.hasActiveVip()` delegates to the rule. That one change covers VipGuard, `/tips/vip`, premium `GET /tips/:id`, prediction gating, `/users/me`, `/auth/me` and the login/refresh responses.
  - Before, the check read `users.vipExpiresAt` (the period end), so grace users got 403.
  - The "new VIP tips" push audience uses the same window.
  - `/users/me` (and the `user` in auth responses) gains `hasVipAccess` and `subscription: {status, currentPeriodEnd, accessEndsAt, inGrace} | null`. `status: "past_due"` with `inGrace: true` means "show Update payment, VIP still on until accessEndsAt". These fields are additive.
  - The expiry sweep and cache sync already agreed (isVip stays true through grace and is cleared when grace ends).
- **M3: leaderboard ties.** New column `leaderboard_entries."competitionRank"`, added by migration `1795500000000-LeaderboardCompetitionRank` (additive, idempotent, backfilled with `RANK()`). The rebuild computes `RANK() OVER (ORDER BY points DESC)` next to the existing unique `rank`.
  - API `rank` is now the competition rank (1, 2, =3, =3, 5).
  - New `position` is the stable display/pagination order; pages are still position ranges, so pagination is unchanged.
  - New `tied` says when to render "=".
  - The same applies to `me` on the leaderboard and to `allTimeRank` in `me/stats`.
- **M9: sessions.** Access tokens now carry `sid` (their refresh-token family). `GET /auth/sessions` marks the caller's session with `current` and `isCurrent`, and adds a server-derived `deviceLabel` ("Chrome on Android"; unknown agents read "Other app or browser").
  - Tokens are never returned.
  - Access tokens issued before this change have no `sid`, so nothing is marked until the next refresh (at most 15 min).
  - Approximate location was not added (it needs a GeoIP database).
- **M8: notification preferences.** `GET /notifications/preferences` returns the saved row, or these defaults when none exists:
  - every type ON (kickoff reminders, prediction settled, streak at risk, VIP expiry, new VIP tips);
  - quiet hours ON, 22:00 to 08:00, time zone `UTC`.

  Nothing is sent until the user enables push on a device, so push is opt-in. The per-type defaults only apply after that opt-in. The frontend should show the switches disabled (not "on") until push is enabled, and hide "New VIP tips" for non-VIP users.

Verified on scratch DB `bkfix_m` (dropped):
- Fresh migrations (5) gave no drift.
- Points 90/70/28/28/5 gave `1, 2, =3, =3, 5` with positions 1-5. A page split across the tie stayed correct. The migration backfill gave `1,2,3,3,5`.
- A past_due user inside grace gets access through the real auth lookup and through rotation; after grace there is no access.
- The push audience includes the grace user.

# Admin users: subscription state (S15)

`GET /users` (admin list) and `GET /users/search` now add, per user, `subscription: { status: 'active' | 'past_due', currentPeriodEnd, accessEndsAt, inGrace } | null`. It comes from the same entitlement helper as `/users/me` (`summarizeSubscription`). All users on a page are loaded with ONE `DISTINCT ON` query, so there is no N+1. `null` means no live subscription. Swagger: `SubscriptionSummaryDto` on `AdminUserDto`. A past-due member now shows as "Past due, VIP until <accessEndsAt>" instead of relying on the `isVip`/`vipExpiresAt` cache. These fields are additive.

# Tips filter UI support (tabs, day strip, league counts, team search)

**`GET /tips` new optional params**
- `view=upcoming|results`:
  - `upcoming` = status `pending`, soonest kickoff first;
  - `results` = `won|lost|void`, most recent first.
  - An explicit `status` narrows the view. A status outside the view returns no rows, so the filter never silently widens.
  - Without `view`, ordering is soonest first, except that `status=won|lost|void` reads newest first.
- `search` (2-60 chars, case-insensitive substring of the match text "Home vs Away"). LIKE wildcards are escaped, and input shorter than 2 chars is ignored. It is served by the new trigram GIN index `idx_tips_match_trgm` (migration `1795600000000-TipsMatchSearch`; best-effort `pg_trgm`, no drift; verified used).

**`GET /tips/facets`** (public, cached 60 s per access tier + filters, invalidated on tip writes). It takes the same params as `/tips` without `page`/`limit` and returns:
`{ timezone: 'UTC', total: number, leagues: [{ league, country | null, count }], days: [{ date: 'YYYY-MM-DD', count }] }`
- `leagues` is sorted by count desc, then name, and ignores the selected `league`. `country` is null when the name exists in more than one country (e.g. "Premier League").
- `days` always has 15 entries (today-7 .. today+7, UTC = Ghana time), zero-filled, and ignores `startDate`/`endDate`.
- Counts only. Non-VIP callers count free tips only (even with `isVip=true`), exactly like the feed they can see.

**What the frontend sends**

| UI | Params |
|---|---|
| Upcoming tab | `view=upcoming&page=1&limit=20` (+ `league`, `isVip`, `search`) |
| Results tab | `view=results&page=1&limit=20` (+ filters; add `status=won\|lost\|void` for one outcome) |
| One selected day (strip or calendar) | add `startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` (same day, whole UTC day) |
| Free / VIP toggle | `isVip=false` / `isVip=true` (VIP only takes effect for entitled users) |
| Day strip + league picker | `GET /tips/facets` with the same params minus `page`/`limit` (and minus the date for the strip, which is ignored anyway) |

Verified on scratch DB `bkfix_tf` (dropped):
- Upcoming returned only pending tips, soonest first. Results returned won, lost and void, newest first.
- `search=man_u` matched a literal underscore, and `%%` matched nothing.
- The free tier saw only free tips in its counts. The days array always had 15 entries.
- The search plan used `idx_tips_match_trgm`, and there was no drift.

# Functional-QA fixes (QA_REPORT.md)

- **ERR-01: rate limits vs normal browsing.**
  - Global tiers are now 120 / 10 s, 600 / min and 10,000 / h per visitor IP (sizing in `common/throttler.config.ts`). One SPA action costs 3-6 calls, and a carrier IP serves many users. A single client is still capped at about 12 req/s.
  - The strict per-route auth limits are unchanged, and refresh keeps its own explicit CGNAT sizing.
  - **SSR:**
    - The Nuxt server can send `X-SSR-Auth: <SSR_PROXY_SECRET>` and `X-SSR-Client-IP: <visitor IP>`. With the exact secret (constant-time compare), the visitor IP is used for rate-limit keys only, through the new global `AppThrottlerGuard`, and the refresh failure penalty uses the same IP.
    - Without the secret the headers are ignored, so a browser cannot spoof an IP. A valid secret with an invalid IP gets a separate `ssr-unknown-client` bucket.
    - New optional env var `SSR_PROXY_SECRET` (>= 32 chars).
  - **Frontend setup:**
    - Put the same value in the Nuxt **private** runtime config (`runtimeConfig.ssrProxySecret`, env `NUXT_SSR_PROXY_SECRET`; never `public`).
    - In the server-side `$fetch`/axios instance only (`import.meta.server`), add both headers. The visitor IP is `getRequestIP(event, { xForwardedFor: true })` behind Cloudflare, or the `cf-connecting-ip` request header.
- **Track record in one call:** `GET /tips/record?access=free|all&limit=1..20` (default `free`, 10) returns `{ access, won, lost, void, total, recent: [{ id, status, kickoffTime, match }] }`.
  - VIP tips are counted only for VIP/admin callers with `access=all`; others get `access: "free"`.
  - Cached 60 s and invalidated by any tip write, including settlement. This replaces the three `?status=` feed calls.
- **ERR-08:** CORS now exposes `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (as well as `X-Request-Id`).
- **ERR-05:** every 429 body says "Too many requests. Please wait N seconds and try again.", with `error: "Too Many Requests"` and a matching `Retry-After`.
- **FLT-06:** `league` is now an **exact, case-insensitive** match, so "Premier League" no longer matches "Ghana Premier League". Facets group leagues the same way (case-insensitive, showing the most common spelling), so picker counts equal the list. Free text goes in `search`.
- **PRED-09:** new predictions accept only `win` or `lose`. `void` returns 400 with "predictedOutcome must be "win" or "lose" (a void call can never earn points)". Existing rows are unchanged.
- **ADM-18:**
  - New `GET /users/:id` (admin) returns the user with roles and `subscription { status, currentPeriodEnd, accessEndsAt, inGrace, planName } | null`.
  - The list and search endpoints now include `planName` too.

Verified on scratch DBs (`bkfix_qa`, `bkfix_qa2`, dropped):
- **Record:** the free view counts free tips only; `all` includes VIP tips.
- **League filter:** "Premier League" is matched exactly; a league picker count equals the list it opens.
- **Admin user:** a past-due member returns `inGrace: true` with the plan name.

# Fast tip posting

The new `admin-tips` module: every route is admin-only (global JwtAuthGuard + `@Roles('admin')`), throttled, typed in Swagger, and uses only our own data (past tips, the seeded leagues and the pick catalogue). Migration `1795700000000-FastTipPosting` adds `tips.publishAt`, the partial index `idx_tips_publish_at` and the `admin_bulk_requests` table (idempotency).

| Endpoint | Body / query | Response |
|---|---|---|
| `POST /admin/tips/parse` (60/min) | `{ text, defaultLeague?, defaultIsVip? }`: one tip per line, max 50 lines | `{ drafts: [{ line, ok, tip: { match, homeTeam, awayTeam, league, country, pick, category, odds, kickoffTime, isVip }, confidence: { homeTeam, awayTeam, league, pick, odds, kickoffTime } (0..1), errors[], warnings[] }] }`. Never saves. |
| `POST /admin/tips/bulk` (20/min) | `{ idempotencyKey (8-100 [A-Za-z0-9_-]), partial?: false, tips: [CreateTip fields + publishAt?] }` (1-50 rows) | `{ idempotencyKey, created, replayed, results: [{ index, ok, id?, errors? }] }` |
| `GET /admin/autocomplete` (240/min) | `type=team\|league\|pick&q=&limit=10` | `{ type, items: [{ value, uses, lastUsedAt, league?, country?, category? }] }` |
| `POST /admin/tips/:id/duplicate` | none | draft `{ match, homeTeam, awayTeam, league, country, pick, category, odds, reasoning, kickoffTime: null, isVip, publishAt: null }` (not saved) |
| `PATCH /admin/tips/:id/schedule` | `{ publishAt: ISO \| null }` (`null` = publish now / cancel the schedule) | `{ id, publishAt, scheduled }` |
| `POST /admin/tips/settle-bulk` (20/min) | `{ dryRun?: false, rows: [{ tipId, homeScore, awayScore, status?: won\|lost\|void, resultNotes? }] }` (1-50 rows) | `{ dryRun, results: [{ tipId, ok, suggestedStatus, status?, alreadySettled?, error? }] }` |

**Parser**
- Accepts:
  - teams separated by `v`, `vs`, `-` or `x`;
  - odds as `1.85` or `@1.85` (a bare `15.30` is read as a time; write big odds as `@12.50`);
  - times as `15:00`, `15.30` or `3pm`;
  - dates as today, tomorrow, a weekday, `27 Dec`, `Dec 27`, `27/12` or `2026-12-27`;
  - the league in `[brackets]`, `(brackets)` or its own field;
  - `VIP` or `#vip` to mark a VIP tip.
- Separate fields with commas (or ` - `); a field may mix the pick with the date/time ("over 2.5 tomorrow 3pm").
- Picks map to our catalogue: 1/X/2 and home/draw/away win, double chance, DNB, over/under N.5 (full time, 1st/2nd half, home/away team), and BTTS yes/no. Anything else is kept as free text with low confidence.
- Team and league names are fuzzy-matched (Dice similarity, accent/case/"FC" insensitive) against our history, which is cached for 5 minutes. A missing league falls back to the team's usual league, with a warning.
- Kickoff is UTC (Ghana time) and must be in the future. A time with no date means today, or tomorrow if that time has passed, with a warning.

**Bulk create**
- One transaction. Per-row validation uses the same rules as single create, plus: kickoff in the future, and `publishAt` in the future and before kickoff.
- `partial: false` (the default) writes nothing if any row is invalid; `partial: true` creates only the valid rows.
- The idempotency key is claimed first. A replay returns the stored result (`replayed: true`). A concurrent duplicate gets 409. Another admin's key gets 409. A server error releases the key so the request can be retried.

**Scheduled publishing**
- While `publishAt` is in the future, the tip is invisible to every non-admin read through one query-time rule: lists, VIP list, facets, record, statistics, detail (404), and predictions (404, so it cannot be predicted).
- The rule is applied in SQL, so it is exact. A 30-second job drops the cached pages when a scheduled tip goes live, so it appears within about 30 seconds.
- Admins see scheduled tips in `GET /tips` with `publishAt` set, so the UI can show "Scheduled".
- The new-VIP-tips broadcast carries counts only and no tip data. SSR uses the same API, so nothing leaks there.

**Bulk settle**
- Each row is its own atomic transaction (`SELECT ... FOR UPDATE`) and is idempotent: the same status again returns `alreadySettled: true` and re-runs nothing. A different status is refused (use the tip edit to correct it).
- After commit, `settleTip` (prediction scoring plus post-commit pushes) runs once per newly settled tip.
- `suggestedStatus` covers 1X2, double chance, DNB, full-time over/under N.5 and BTTS. It is never applied on its own: rows without an admin-confirmed `status` are rejected, and `dryRun: true` returns suggestions only.

Verified on scratch DB `bkfix_at` (dropped):
- No drift. Parsing against real data (a fuzzy "Arsnal", VIP and league) works.
- Autocomplete ranks by use and adds the usual league and country.
- Bulk create: all-or-nothing created 0, partial created 2 of 3, a replay created nothing new.
- A scheduled tip was hidden from anonymous and VIP feeds, facets, statistics and detail (404), and predicting on it returned 404. Admins saw it. "Publish now" made it visible, and the release job invalidated the cache.
- Bulk settle: dry run suggested `won`. Settling scored the tip exactly once; a repeat returned `alreadySettled`, and a conflicting status was refused.

# Posting-tools QA fixes (POSTING_TOOLS_QA.md)

**One canonical pick model (H5/H6).** `src/tips/markets.ts` is used by single create/update, bulk create, the quick-post parser, settle suggestions, the pick catalogue (seed and usage counts) and pick autocomplete.
- Categories keep the catalogue market names. The `pick` column now stores a **human label**, so every API response already carries it and no client needs to translate codes.
- Canonical labels:

  | Market (category) | Labels |
  |---|---|
  | Full Time, 1st Half | `Home win`, `Draw`, `Away win` |
  | FT Double Chance, 1st Half Double Chance | `Home or draw`, `Draw or away`, `Home or away` |
  | Full Time / 1st Half / 2nd Half / Home Team / Away Team Goals | `Over N.5`, `Under N.5` |
  | BTTS | `Both teams to score: Yes`, `Both teams to score: No` |
  | DNB | `Home (draw no bet)`, `Away (draw no bet)` |
  | HT/FT | `Home / Home`, `Draw / Home`, ... |
  | Correct Score | `2-1` (the score is kept) |
- Aliases are normalised on input: `1`, `home`, `Home Win` with category `1X2`, `O2.5`, `over 2.5 goals`, category `Over/Under`, `GG`/`NG`, `BTTS`, `yes` with BTTS, `x2`, `dnb 1`, `1/1`, `correct score 2-1`. Unknown picks are kept exactly as typed.
- **Display fallback** for any cached legacy value (`DISPLAY_FALLBACK` in `markets.ts`): `1`→Home win, `X`→Draw, `2`→Away win, `1X`→Home or draw, `X2`→Draw or away, `12`→Home or away, `BTTS Yes`/`GG`→Both teams to score: Yes, `BTTS No`/`NG`→Both teams to score: No, `DNB 1`/`DNB 2`→Home/Away (draw no bet).
- **Data migration `1795800000000-CanonicalPicks`** normalises existing tips and merges the catalogue rows (summing usage).
  - It is idempotent, and reversible: originals are saved in `pick_canon_backup_tips` / `pick_canon_backup_picks`, and `down()` restores them.
  - Verified on a scratch copy restored from `betting_tips_20261220_193354.dump`, via the full legacy path ("1"→Home win, "1X"→Home or draw, "BTTS Yes"→Both teams to score: Yes).
  - Verified on a scratch DB with demo-style values ("Home Win"/1X2, "Over 2.5 goals", "GG"/General, "X", "Asian handicap -1" kept as typed).
  - On both: a re-run changed nothing, revert restored the exact originals, re-apply gave the same result, and there was no drift.
- **Settle suggestions** work on any alias, for 1X2, double chance, DNB, full-time/home/away goals, BTTS and correct score. They return null ("cannot judge") for half-time markets, HT/FT and free text.

**Quick-post parser (H1, H2, M3, M9, Lows)**
- Fields are split on `,`, `;`, `|` and a spaced ` - `. "Liverpool - Everton - away win - 2.10 - 27 Dec 17:30" now parses fully.
- Odds come before times:
  - odds = a decimal 1.01-1000, optionally `@`;
  - a time needs `:`/`h`, am/pm, or a date word in the same field ("Sat 15.30");
  - so `2.10` is odds, and `15.30` alone is odds.
- Names are never auto-substituted. Only exact (case/accent/"FC"-insensitive) matches use our spelling. Anything else is kept as typed, with `suggestions: [{ field, value, score }]` and a warning ("New team X" / "did you mean Y?"), and `needsReview: true` with `ok: false`.
  - Send `acceptNewNames: true` once the admin has confirmed. Leagues follow the same rule.
- A day-month up to 60 days in the past is "in the past" (an error), not next year. Older dates roll over with an "Assumed 2027" warning.
- New precise errors: `Odds 150 out of range (1.01-100)` and `Invalid time "25:00"`.

**Validation and other rules**
- **H4:** `match` must be "Home vs Away" (v / vs / x / -) with both teams named and different. Applies to single create, update, bulk and the parser.
- **H7:** new tips need a future kickoff ("Kickoff is in the past"). On update, moving the kickoff into the past is refused, but other fields of a started tip remain editable.
- **M6:** won/lost are refused before kickoff (single status update, tip edit and settle-bulk); `void` is always allowed.
- **Low:** reusing an idempotency key with different content gets 409.
- **Low:** a public tip that already has predictions cannot be hidden again by scheduling.
- **M8:** pick autocomplete accepts aliases ("home" or "1" finds "Home win"), and catalogue counts now track real usage.

# Partner promotions (affiliates and ad placements)

New `promotions` module; the full request/response contract is in `PROMOTIONS_API.md`. Migration `1795900000000-Promotions` (additive; verified up, down, up and no drift on `ssb_demo`) adds `promo_partners`, `promo_clicks` (with `firstOfDay` and the partial unique index `UQ_promo_clicks_first`), `promo_daily_stats` (`views`, `clicks`, `uniqueClicks`, index on `day`) and the single-row `promo_settings`. New env var `TRUST_CF_IPCOUNTRY` (default `false`; set to `false` in both `.do` specs).

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /promotions?placement=&tipId=` | public (token optional) | Placements: `tip_line, home, dashboard, bookmakers, list_row, footer`. Filters: active, date window, country, VIP. Empty list = render nothing. |
| `GET /go/:slug?p=&t=` | public, 20/10 s and 60/min | Logs the click and 302s to the partner's **stored** URL. Unknown, inactive or out-of-date partners, a country the partner is not licensed for (or an unknown one), and throttled requests all get a 302 to `<FRONTEND_URL>/bookmakers` with no click counted. Never JSON, never cookies. |
| `GET /promotions/logo/:id/:hash` | public | Immutable 1-year cache, `nosniff`, sandbox CSP, CORP `cross-origin`. |
| `POST /promotions/views` | public, 10/10 s and 30/min | Batched impressions (max 20), counted per day, only for placements the partner is assigned to. |
| `/admin/promotions` (list, create, `PATCH/DELETE :id`, `POST/DELETE :id/logo`, `POST reorder`, `GET/PATCH settings`, `GET stats`) | admin role | CRUD, logo upload (multipart field `logo`), ordering (full id list only), list-row switch, views/clicks/unique clicks/CTR. |

**Rules**
- **Country:** the API is not behind Cloudflare, so the country comes only from `X-SSR-Client-Country` with a valid `X-SSR-Auth` (the same trust rule as the IP; a valid SSR call without it counts as unknown). `CF-IPCountry` is read only when `TRUST_CF_IPCOUNTRY=true`. `XX` and `T1` count as unknown. A partner with a countries list is shown, and linked by `/go`, only for a known, listed country. See `clientCountry()` in `common/client-ip.ts`.
- **Calling through Nuxt:** the frontend sends every promotion call (list, views, `/go`) through its Nuxt server with `X-SSR-Auth`, `X-SSR-Client-IP` and `X-SSR-Client-Country`. Throttling and the click's visitor hash then use the forwarded IP (`rateLimitIp`). `/go` answers a plain 302 with an absolute `Location` and no cookies, which the Nuxt route passes on.
- **VIP:** `hasVipAccess` users get nothing for the placements in `promo_settings.vipHidePlacements` (default `home, dashboard, list_row`). `list_row` stays empty until an admin turns `listRowEnabled` on.
- **Rotation:** `tip_line` (3), `home`/`dashboard`/`list_row` (1) use weighted random sampling without replacement. `bookmakers` (50) and `footer` (12) follow the admin order.
- **Cache:** the DB read is cached for 60 s per placement through the shared cache manager, and every admin write clears it. Dates, country and VIP are applied per request, so an offer disappears the moment it ends.
- **Counting:**
  - `clicks` counts every click.
  - `uniqueClicks` counts only the visitor's first click per partner and UTC day. The insert claims the `firstOfDay` slot with `ON CONFLICT ... DO NOTHING` on the partial unique index, so the count stays right under concurrency. The visitor hash already rotates daily.
  - Admin CTR = `uniqueClicks / views`.

**Security**
- **No open redirect:** the redirect target is only ever `promo_partners.affiliateUrl`, re-validated at redirect time. Query values only feed the click log (`p` must be a valid placement, otherwise `unknown`; `t` must be a UUID, otherwise null). The affiliate URL is never sent to the browser.
- **URL rule:** absolute `https://`, a real dotted host (not localhost), no credentials, no whitespace, control characters or backslashes, at most 2048 chars. Applied in the DTO (`@IsAffiliateUrl`) and again in the service.
- **Logo:** PNG, JPEG or WebP, identified by magic bytes (the filename and declared type are ignored, and SVG is refused). Max 200 KB (multer limit, so 413) and 16-2000 px. Pixel size is read from the header and returned as `logoWidth`/`logoHeight` so the UI can reserve space (no CLS). The URL carries a content hash, so a new upload gets a new URL.
- **Privacy:** clicks store the partner, placement, tip id, country and `visitorHash = sha256(HMAC(JWT_SECRET, "promo-visitor-salt:" + UTC day) + ":" + ip)`. No raw IP is stored, and the salt rotates daily. A nightly job, run under an advisory lock so only one instance does it, deletes click rows older than 180 days; the daily aggregates are kept.
- **Inflation:** views count only for the partner's assigned placements, with a tight throttle; unique clicks drive CTR; a throttled `/go` redirects without counting.
- **Route posture:** `route-posture.spec.ts` now covers the promotions and admin-tips controllers and reads class-level `@Roles`/`@Public` as well. `PromotionsController.views` is allowlisted as a public mutation, and the three public GETs are on the reviewed list.

**Verified live** (local build against `ssb_demo`, smoke partners removed afterwards):
- country filtering; a forged SSR country ignored, a valid one honoured;
- `/go` 302 to the stored URL with an `https://evil` query ignored; the 21st request in 10 s throttled;
- logo headers and a wrong-hash 404;
- view dedupe;
- admin: 401 without a token; a `javascript:` URL gave 400, a duplicate slug 409, an SVG logo 400 and a 250 KB logo 413;
- reorder, stats, and delete cascading to clicks and stats.

# Admin tips search: teams or league

- `GET /tips` takes an optional `searchIn=teams|teams_league` (`QueryTipsDto`, `@IsIn`). `teams` (default) keeps the public team search on `tip.match`. `teams_league` matches `tip.match ILIKE :search OR tip.league ILIKE :search` (partial, case-insensitive, LIKE wildcards escaped), served by `idx_tips_match_trgm` and `idx_tips_league_trgm`; no migration needed. `searchIn` is part of the feed, count and facet cache keys. Used by the admin tips list ("Search teams or league").
- Tests (`src/tips/tips-filters.spec.ts`): the OR condition, a league-only match ("prem" finds Premier League, not the teams), cache-key separation, no condition without a usable search, DTO validation.

## SEO: locked VIP tip teaser on 403
`GET /tips/:id` for a VIP tip and a non-entitled caller still answers 403, and the body now carries `teaser: { id, match, league, kickoffTime, status }` (never pick, odds, market or reasoning) so the website can give the locked page a neutral, dated title. `AllExceptionsFilter` passes `teaser` through on 403 responses only. Tests: `tips.service.spec.ts`, `all-exceptions.filter.spec.ts`.
