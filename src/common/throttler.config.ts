import { createHash } from 'crypto';

/**
 * Global rate-limit tiers (per client IP).
 *
 * IMPORTANT: a route-level `@Throttle({ <name>: { limit, ttl } })` only takes
 * effect if a throttler called `<name>` is registered here. Routes in this
 * codebase override the tier named `default`; an earlier version registered
 * `short/medium/long` only, so every per-route limit (login 8/min,
 * forgot-password 3/h, ...) was silently ignored. `throttler.config.spec.ts`
 * fails the build if a `@Throttle` names a tier that does not exist.
 *
 * NOTE: ALL three tiers apply to every route (a request must pass each one).
 * A route that needs a higher ceiling than the global `short` (10 / 10 s) or
 * `long` (1000 / h) must override those tiers too, not just `default`:
 * overriding only `default` leaves `short` capping the route at 10 requests
 * per 10 s per IP, which is far too tight behind a carrier-grade NAT.
 */
/*
 * Sizing (per visitor IP; SSR traffic is keyed on the forwarded visitor IP,
 * see common/client-ip.ts). One SPA action costs ~3-6 API calls (home = 6,
 * a tips filter change = 3-4), so one active user bursts ~10-20 requests in
 * 10 s. Mobile carriers put many users behind one IP (CGNAT): assume ~10 of
 * them acting in the same 10 s window and ~60 in the same minute.
 *   short   10 s: 120   (~10 users x ~12 calls)
 *   default  1 min: 600 (~60 users x ~10 calls)
 *   long     1 h: 10000
 * A single abusive client is still cut off at ~12 req/s. Sensitive routes
 * keep their own, much tighter per-route limits (login, register, reset...).
 */
export const THROTTLERS = [
  { name: 'short', ttl: 10_000, limit: 120 },
  { name: 'default', ttl: 60_000, limit: 600 },
  { name: 'long', ttl: 3_600_000, limit: 10_000 },
];

/**
 * POST /auth/refresh limits. Users are mostly on mobile carriers where
 * carrier-grade NAT puts hundreds of subscribers behind ONE public IP.
 * Sizing: assume up to ~500 active users per IP, each refreshing about every
 * 15 minutes (~33 / min steady), with multi-tab / app-resume bursts of ~3x
 * (~100 / min) and a short synchronized burst after a network blip.
 *  - per IP, 10 s:  100   (burst after a blip)
 *  - per IP, 1 min: 300   (3x the burst rate; ~9x steady)
 *  - per IP, 1 h:   3000  (500 users x 4 refreshes/h x ~1.5 retries)
 * Abuse is stopped by token-level controls instead of a tiny IP cap:
 *  - a FAILED attempt (unknown/expired/reused token) costs the IP
 *    `REFRESH_FAILURE_WEIGHT` hits, so one IP can burn only
 *    300 / 5 = 60 bad tokens per minute before it is throttled;
 *  - one refresh token (hashed) may be presented at most
 *    `REFRESH_TOKEN_LIMIT` times per minute, from any IP.
 */
export const REFRESH_LIMITS = {
  short: { limit: 100, ttl: 10_000 },
  default: { limit: 300, ttl: 60_000 },
  long: { limit: 3000, ttl: 3_600_000 },
};
export const REFRESH_FAILURE_WEIGHT = 5;
export const REFRESH_TOKEN_LIMIT = 10;
export const REFRESH_TOKEN_TTL_MS = 60_000;

/** Storage key of the per-IP `default` counter for the refresh route (shared by the guard and failure penalties). */
export function refreshIpKey(ip: string): string {
  return createHash('sha256').update(`auth-refresh-ip:${ip}`).digest('hex');
}
