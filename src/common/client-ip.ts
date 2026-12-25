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
