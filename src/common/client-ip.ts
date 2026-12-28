import { timingSafeEqual } from 'crypto';
import { isIP } from 'net';
import type { Request } from 'express';

/**
 * Server-side rendering (Nuxt) calls the API from ONE server IP, so without
 * help every SSR page view would share a single rate-limit bucket. The Nuxt
 * server proves itself with a shared secret and passes the visitor's IP:
 *
 *   X-SSR-Auth:      <SSR_PROXY_SECRET>            (server-only, never in the browser bundle)
 *   X-SSR-Client-IP: <visitor IP as the Nuxt server saw it>
 *
 * Only when the secret matches (constant-time) is X-SSR-Client-IP used, and
 * only for rate-limit keys. A browser cannot spoof it: without the secret the
 * headers are ignored and the socket / trusted-proxy IP (`req.ip`) is used.
 */
export const SSR_AUTH_HEADER = 'x-ssr-auth';
export const SSR_CLIENT_IP_HEADER = 'x-ssr-client-ip';

type Req = Pick<Request, 'headers' | 'ip'> & { clientIp?: string };

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The IP to rate-limit on. Memoised on the request (`req.clientIp`) so the
 * guard and controllers (failure penalties) always agree.
 */
export function rateLimitIp(req: Req, ssrSecret: string | undefined): string {
  if (req.clientIp) return req.clientIp;
  let ip = req.ip ?? 'unknown';
  const auth = req.headers[SSR_AUTH_HEADER];
  if (ssrSecret && typeof auth === 'string' && safeEqual(auth, ssrSecret)) {
    const fwd = req.headers[SSR_CLIENT_IP_HEADER];
    const candidate = typeof fwd === 'string' ? fwd.trim() : '';
    // A valid secret without a usable visitor IP gets its own SSR bucket,
    // never the browser-facing key of the Nuxt server's IP.
    ip = isIP(candidate) ? candidate : 'ssr-unknown-client';
  }
  req.clientIp = ip;
  return ip;
}

/**
 * Visitor country (ISO 3166-1 alpha-2, upper case) for promotion targeting.
 *
 *   - X-SSR-Client-Country: forwarded by the Nuxt server from the
 *     `cf-ipcountry` header Cloudflare added to the page request. Trusted
 *     ONLY with a valid X-SSR-Auth (same rule as X-SSR-Client-IP).
 *   - CF-IPCountry: set by Cloudflare in front of the API. Trusted ONLY when
 *     `trustCfIpCountry` (env TRUST_CF_IPCOUNTRY) is on, i.e. the API itself
 *     is behind Cloudflare. Otherwise any client could forge it.
 *
 * Returns null when unknown. Cloudflare's `XX` (unknown) and `T1` (Tor) are
 * treated as unknown, so geo-restricted offers are not shown.
 */
export const SSR_CLIENT_COUNTRY_HEADER = 'x-ssr-client-country';
export const CF_COUNTRY_HEADER = 'cf-ipcountry';

function normaliseCountry(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const c = v.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === 'XX' || c === 'T1') return null;
  return c;
}

export function clientCountry(
  req: Pick<Request, 'headers'>,
  ssrSecret: string | undefined,
  trustCfIpCountry = false,
): string | null {
  const auth = req.headers[SSR_AUTH_HEADER];
  if (ssrSecret && typeof auth === 'string' && safeEqual(auth, ssrSecret)) {
    // The API request came from our Nuxt server, so its own CF-IPCountry
    // is the server's location, not the visitor's: use only the forwarded one.
    return normaliseCountry(req.headers[SSR_CLIENT_COUNTRY_HEADER]);
  }
  return trustCfIpCountry
    ? normaliseCountry(req.headers[CF_COUNTRY_HEADER])
    : null;
}
