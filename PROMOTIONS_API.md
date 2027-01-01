# Promotions API contract (partners, affiliate links, ad placements)

This is the contract between the backend `promotions` module and the frontend.
Change it only together with the code.

## URL conventions

- Every path below is under the API's global prefix `/api`.
- `logoUrl` and `clickUrl` in responses are **origin-relative paths that already start with `/api/`**,
  for example `/api/go/1xbet?p=tip_line`. The frontend builds the absolute URL from the
  **origin** of `NUXT_PUBLIC_API_BASE` (which itself already ends in `/api`):
  `new URL(path, new URL(apiBase).origin).toString()`. Do not prepend `apiBase` itself,
  or `/api` is doubled.
- All dates are ISO 8601 strings in UTC. `day` values are `YYYY-MM-DD` (UTC).
- Errors use the app's normal error body (`{ statusCode, message, ... }`).

## Placement enum

```
tip_line | home | dashboard | bookmakers | list_row | footer
```

| placement   | where                                             | max items returned | order                         | VIP sees it (default) |
|-------------|---------------------------------------------------|--------------------|-------------------------------|-----------------------|
| `tip_line`  | "Bet this tip at ..." line (tip page, fixture row)| 3                  | weighted rotation             | yes                   |
| `home`      | offer line on the home page                       | 1                  | weighted rotation             | no                    |
| `dashboard` | offer line on the dashboard                       | 1                  | weighted rotation             | no                    |
| `bookmakers`| `/bookmakers` comparison page                     | 50                 | `sortOrder` (admin ordering)  | yes                   |
| `list_row`  | sponsored row inside fixture lists                | 1                  | weighted rotation             | no                    |
| `footer`    | "Our partners" logos in the footer                | 12                 | `sortOrder`                   | yes                   |

- "Weighted rotation": each request picks partners at random, weighted by `weight`, without repeats.
- `list_row` returns an empty list unless the admin setting `listRowEnabled` is on.
- Hidden for VIPs = the placements in the setting `vipHidePlacements` (default `home, dashboard, list_row`).
  The API already applies this when a valid access token is sent: a VIP gets `items: []` for those
  placements. The frontend should still skip the request/rendering for VIPs (and hide AdSense for VIPs).
- **Empty list = render nothing at all** (no box, no reserved space, no placeholder text).

## Public endpoints

### `GET /api/promotions?placement=<placement>&tipId=<uuid>`

- Auth: public. An `Authorization: Bearer <access token>` is optional; when valid it is used for the VIP rule.
- Query:
  - `placement` (required, one of the enum)
  - `tipId` (optional, UUID): only copied into each item's `clickUrl` as `&t=<tipId>`.
- Country targeting: see "Visitor country" below. In short: the country comes from `X-SSR-Client-Country`
  with a valid `X-SSR-Auth`, so call this through the Nuxt server. A partner with an empty `countries` list
  shows everywhere. A partner with a list shows only when the visitor's country is known and on the list
  (unknown country, `XX` or `T1` = only partners with an empty list).
- Also filtered by: `active = true`, `startsAt <= now` (or null), `endsAt > now` (or null), the placement
  being in the partner's `placements`.
- The DB read is cached server-side 60 s per placement (admin edits clear it at once); the date window,
  country and VIP rules are applied per request on top of it. Response is `Cache-Control: private, no-store`
  (it depends on the viewer).
- Throttle: global tiers.

Response `200`:

```json
{
  "placement": "tip_line",
  "items": [
    {
      "id": "6f1c2a8e-....",            // uuid
      "name": "1xBet",
      "slug": "1xbet",
      "logoUrl": "/api/promotions/logo/6f1c2a8e-..../9b2e41c0a1d3f5e7",  // string | null (null = no logo uploaded: show the name as text)
      "logoWidth": 240,                 // number | null, intrinsic pixel size of the uploaded logo
      "logoHeight": 80,                 // number | null
      "promoCode": "SSB",               // string | null
      "bonusHeadline": "200% up to GHS 1,000",  // string | null
      "bonusTerms": "New customers, min deposit GHS 10, 5x wagering.", // string | null
      "paymentMethods": ["MTN MoMo", "Vodafone Cash"], // string[] (may be empty)
      "placement": "tip_line",          // echo of the requested placement
      "clickUrl": "/api/go/1xbet?p=tip_line&t=<tipId>"  // always use this for the link href
    }
  ]
}
```

Affiliate links in the UI: `href = absolute(clickUrl)`, `rel="sponsored nofollow noopener"`, `target="_blank"`.
The raw affiliate URL is never sent to the browser.

### `GET /api/go/:slug?p=<placement>&t=<tipId>`

- Auth: public. Throttle: `default` 60/min and `short` 20/10 s per visitor IP (the forwarded
  `X-SSR-Client-IP` when called through the Nuxt server with a valid `X-SSR-Auth`).
- Records a click (partner, placement, tip id, country, hashed visitor id; never the raw IP), adds one to the
  day's `clicks` and, if it is this visitor's first click on this partner today, one to `uniqueClicks`.
  It then answers **`302 Found`** with `Location: <affiliateUrl from the database>`. The target never comes
  from the query string. `p` must be a valid placement or one of the click-only sources `booking` (a booking
  code's "Open <bookmaker>" link) and `reward` (the registration links on `/bookmakers/reward`); anything else is
  recorded as `unknown`. `t` must be a UUID (otherwise ignored). Stats rows show `booking` and `reward` like any
  placement (they have clicks but no views).
- **Always a 302, never JSON.** It goes to the absolute `<FRONTEND_URL>/bookmakers`, with no click counted, when:
  - the partner is unknown, inactive or out of its date window;
  - **licensing**: the partner has a `countries` list and the visitor's country is unknown or not on it
    (partners with an empty list are unaffected);
  - the request is **throttled** (instead of a 429).
- Response headers: `Location` (absolute https URL), `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`,
  `Referrer-Policy: no-referrer` (helmet default). **No `Set-Cookie`**, ever. There is no body to show.

### `GET /api/promotions/logo/:id/:hash`

- Auth: public. No throttle beyond the global tiers.
- Serves the logo bytes with its stored `Content-Type` (`image/png`, `image/jpeg` or `image/webp`),
  `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: cross-origin`.
- `404` when the partner has no logo or `:hash` is not the current logo hash (a new upload changes the hash,
  and so the URL).

### `POST /api/promotions/views`

- Auth: public. Throttle: `default` **30/min** and `short` **10/10 s** per visitor IP (the forwarded
  `X-SSR-Client-IP` when called through the Nuxt server with a valid `X-SSR-Auth`).
- Body:

```json
{ "items": [ { "partnerId": "<uuid>", "placement": "home" } ] }
```

  `items`: 1 to 20 entries. Duplicates in one batch are counted once. Unknown partner ids are ignored, and so
  are placements the partner is not assigned to (only real impressions count).
- Response: `204 No Content`.
- The frontend should batch views from an IntersectionObserver and send them once (or every few seconds)
  to its own Nuxt server route, which forwards them here (see below). Browser to Nuxt route:
  `fetch(url, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body })`.
  The Nuxt route must send `Content-Type: application/json` to the API (it only parses JSON).

## Visitor country and calling through the Nuxt server

The API runs on Railway (`api.successsecretbet.com`, DNS-only), **not** behind the Cloudflare proxy, so a `CF-IPCountry` header reaching it
directly could be set by anyone (and is absent for real browsers).

- The API takes the visitor country **only** from `X-SSR-Client-Country`, and only when the same request has
  a valid `X-SSR-Auth` (same trust rule as `X-SSR-Client-IP`). With a valid `X-SSR-Auth` but no usable
  forwarded country, the country is unknown.
- `CF-IPCountry` is used only when the env var `TRUST_CF_IPCOUNTRY=true` (default `false`; meant only for
  an API proxied through Cloudflare). On staging and production it is `false`.
- So the frontend routes **all** promotion calls through its own Nuxt server (Cloudflare Pages sees the
  visitor's `cf-ipcountry`): `GET /promotions`, `POST /promotions/views` and `GET /go/:slug`. For each, the
  Nuxt server sends:
  - `X-SSR-Auth: <NUXT_SSR_PROXY_SECRET>`
  - `X-SSR-Client-IP: <visitor IP>` (rate limits and the click's visitor hash use it)
  - `X-SSR-Client-Country: <incoming cf-ipcountry>` (two letters; `XX`/`T1` = unknown)
  - `Authorization: Bearer <token>` on `GET /promotions` if the visitor is signed in (VIP rule)
- **`/go` through Nuxt:** call `GET <apiBase>/go/<slug>?p=..&t=..` server-side with `redirect: 'manual'`,
  read the `Location` header (always an absolute URL: the affiliate URL or `<FRONTEND_URL>/bookmakers`) and
  answer the browser with your own `302` to that `Location`, `Cache-Control: no-store`. Don't forward
  cookies either way; the API sets none. If the API can't be reached, redirect to `/bookmakers` yourself.
  The `clickUrl` in list responses stays `/api/go/<slug>?p=..&t=..`; the frontend maps it to its own route.

## Admin endpoints (JWT + role `admin`)

All require `Authorization: Bearer <access token>` of a user with the `admin` role
(401 without a token, 403 without the role).

### Admin partner shape (`AdminPartner`)

```json
{
  "id": "uuid",
  "name": "1xBet",
  "slug": "1xbet",
  "affiliateUrl": "https://refpa.example.com/L?tag=...",
  "promoCode": "SSB",                 // string | null
  "bonusHeadline": "200% up to GHS 1,000", // string | null
  "bonusTerms": "...",                // string | null
  "paymentMethods": ["MTN MoMo"],     // string[]
  "countries": ["GH", "NG"],          // string[] ISO 3166-1 alpha-2, uppercase; [] = all countries
  "placements": ["tip_line", "bookmakers", "footer"], // Placement[]
  "weight": 10,                       // int 1..100
  "active": true,
  "startsAt": "2027-01-01T00:00:00.000Z", // string | null
  "endsAt": null,                     // string | null
  "sortOrder": 0,                     // int, lower first
  "logoUrl": "/api/promotions/logo/<id>/<hash>", // string | null
  "logoWidth": 240,                   // number | null
  "logoHeight": 80,                   // number | null
  "logoMime": "image/png",            // string | null
  "logoBytes": 10234,                 // number | null
  "liveNow": true,                    // active and inside its date window right now
  "createdAt": "ISO",
  "updatedAt": "ISO"
}
```

### `GET /api/admin/promotions`

Response `200`: `{ "items": AdminPartner[] }` ordered by `sortOrder`, then `name`.

### `POST /api/admin/promotions`

Body (create):

| field          | type                     | rules                                                                 |
|----------------|--------------------------|-----------------------------------------------------------------------|
| `name`         | string                   | required, 1..60 chars                                                 |
| `slug`         | string                   | optional, `^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$`; derived from name if omitted; unique (409 if taken) |
| `affiliateUrl` | string                   | required, absolute `https://` URL, max 2048 chars, no `user:pass@`, no whitespace |
| `promoCode`    | string \| null           | optional, max 30, `^[A-Za-z0-9_-]+$`                                   |
| `bonusHeadline`| string \| null           | optional, max 80                                                       |
| `bonusTerms`   | string \| null           | optional, max 200                                                      |
| `paymentMethods`| string[]                | optional, max 12 items, each 1..30 chars                               |
| `countries`    | string[]                 | optional, max 250, each `^[A-Z]{2}$` (lowercase is upper-cased)        |
| `placements`   | Placement[]              | optional, unique values from the enum                                  |
| `weight`       | int                      | optional, 1..100, default 10                                           |
| `active`       | boolean                  | optional, default `true`                                               |
| `startsAt`     | ISO string \| null       | optional                                                               |
| `endsAt`       | ISO string \| null       | optional, must be after `startsAt`                                     |

New partners are appended at the end (`sortOrder = max + 1`).
Response `201`: `AdminPartner`. Errors: `400` validation, `409` slug taken.

### `PATCH /api/admin/promotions/:id`

Body: any subset of the create fields (nullable ones accept `null` to clear). Response `200`: `AdminPartner`.
`404` unknown id, `409` slug taken.

### `DELETE /api/admin/promotions/:id`

Response `204`. Deletes the partner with its clicks and daily stats.

### `POST /api/admin/promotions/:id/logo`

- `multipart/form-data`, file field name **`logo`**.
- PNG, JPEG or WebP only (checked by magic bytes, not by the filename or the declared type). SVG is refused.
  Max **200 KB** (204800 bytes). Width and height must be 16..2000 px.
- Response `200`: `AdminPartner` (with the new `logoUrl`). Errors: `400` (missing file, wrong type, bad image),
  `413` (too large), `404` unknown id.

### `DELETE /api/admin/promotions/:id/logo`

Response `200`: `AdminPartner` with `logoUrl: null`.

### `POST /api/admin/promotions/reorder`

Body: `{ "ids": ["uuid", "uuid", ...] }` (1..200 unique ids; the full list in the new order).
Must be **every** partner id exactly once, in the new order: unknown ids, duplicates or a partial list
give `400`. Sets `sortOrder` to each id's index.
Response `200`: `{ "items": AdminPartner[] }` (new order).

### `GET /api/admin/promotions/settings`

Response `200`:

```json
{ "listRowEnabled": false, "vipHidePlacements": ["home", "dashboard", "list_row"] }
```

### `PATCH /api/admin/promotions/settings`

Body: `{ "listRowEnabled"?: boolean, "vipHidePlacements"?: Placement[] }`. Response `200`: the settings object.

### `GET /api/admin/promotions/stats?from=YYYY-MM-DD&to=YYYY-MM-DD`

- Both optional. Default: the last 7 days including today (UTC). `from <= to`, range at most 366 days.
- Response `200`:

```json
{
  "from": "2027-01-01",
  "to": "2027-01-07",
  "totals": { "views": 1200, "clicks": 41, "uniqueClicks": 36, "ctr": 0.03 },
  "rows": [
    {
      "partnerId": "uuid",
      "partnerName": "1xBet",
      "placement": "tip_line",
      "views": 800,
      "clicks": 34,
      "uniqueClicks": 30,
      "ctr": 0.0375
    }
  ],
  "daily": [ { "day": "2027-01-01", "views": 150, "clicks": 5, "uniqueClicks": 4 } ]
}
```

- `clicks` = every click; `uniqueClicks` = first click per visitor, partner and UTC day (counted on the
  placement of that first click).
- `ctr` = **uniqueClicks** / views (0 when views is 0), a fraction (multiply by 100 for a percentage).
- `rows` ordered by uniqueClicks desc, then clicks desc, then views desc. `daily` has one entry per day with any data, ascending.

## Booking codes and the sign-up reward

### `GET /api/promotions/booking-codes?placement=<home|today|dashboard|tip|vip>&tipId=<uuid>`

- Auth: public; a valid token lets the API apply the VIP rule. `Cache-Control: private, no-store`.
- Returns `{ placement, slips: [{ key, label, isVip, totalOdds, validUntil, tips: [{ id, match, league, pick, odds,
  kickoffTime }], codes: [{ id, code, partner: { id, name, slug, logoUrl, logoWidth, logoHeight, promoCode },
  clickUrl }] }] }`. Codes for the same tips are one slip with one code per bookmaker.
- Only codes whose `validUntil` is ahead, for partners that are active, in their date window and allowed in the
  visitor's country (same rule as partners). A code whose tip is withdrawn or not yet published is left out.
- **VIP codes are only ever returned to a member with live VIP** (`placement=vip`, or `tip` for a VIP tip);
  `home`, `today` and `dashboard` return free codes only. `tip` needs `tipId` and returns codes containing it.
- `clickUrl` is `/api/go/<slug>?p=booking[&t=<tipId>]`; never the affiliate URL.
- `totalOdds` is the product of our posted odds, not a bookmaker's price.

### `POST /api/promotions/reward-claims` (signed in) and `GET /api/promotions/reward-claims/me`

- Body `{ partnerId, accountId (3-40 letters, digits, dashes; spaces ignored), note? (max 300) }`.
  Throttle `default` 20/hour per IP (carrier NAT). 409 when the member already received the reward (one per member), already has
  a request waiting, or the account ID was already sent for that bookmaker (rejected claims do not count).
- `me` lists the member's requests: `{ items: [{ id, partner: { id, name }, accountId, status, createdAt,
  reviewedAt, reason }] }` (`reason` only when rejected).

### Admin (JWT + role `admin`)

- `GET /api/admin/promotions/booking-codes`: today's codes (live, and expired in the last 24 h), with tips.
- `GET /api/admin/promotions/booking-codes/tips`: tips that can go in a slip (pending, kickoff in the next 48 h).
- `POST /api/admin/promotions/booking-codes` `{ partnerId, code, label, tipIds[1..30], totalOdds?, validUntil?,
  isVip? }`. `validUntil` defaults to the earliest kickoff and may not be after the last one. A slip with a VIP tip
  must be `isVip`. 409 for the same live code twice.
- `DELETE /api/admin/promotions/booking-codes/:id`.
- `GET /api/admin/promotions/reward-claims?status=&page=`: 50 per page, plus the `pending` count.
- `POST /api/admin/promotions/reward-claims/:id/approve`: adds 7 VIP days through the audited admin grant (the same
  code as `POST /users/:id/grant-vip` / `extend-vip`; a live VIP period is extended from its end) and emails the
  member. Answers the claim plus `vipEndsAt`.
- `POST /api/admin/promotions/reward-claims/:id/reject` `{ reason (3-300) }`: the member is emailed the reason.
- A partner with reward claims cannot be deleted (409); switch it off instead.
