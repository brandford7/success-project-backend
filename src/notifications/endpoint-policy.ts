import { BadRequestException } from '@nestjs/common';
import { isIP } from 'net';

/**
 * Push-service host allow-list.
 *
 * The server will later POST to whatever endpoint a client registers, so an
 * unrestricted endpoint is a server-side request forgery primitive. Only the
 * real browser push services are accepted (https, port 443, hostname, no
 * credentials). Entries match the exact host or any subdomain of it.
 */
export const BUILTIN_PUSH_HOSTS: readonly string[] = [
  'fcm.googleapis.com', // Chrome, Edge (Chromium), Opera, Samsung Internet, Brave
  'push.services.mozilla.com', // Firefox (updates.push.services.mozilla.com, ...)
  'push.apple.com', // Safari / iOS web apps (web.push.apple.com, ...)
  'notify.windows.com', // legacy Edge / WNS (wns2-*.notify.windows.com)
];

export const MAX_ENDPOINT_LENGTH = 2048;

export interface ValidEndpoint {
  endpoint: string;
  host: string;
}

export function validatePushEndpoint(
  raw: string,
  extraSuffixes: readonly string[] = [],
): ValidEndpoint {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_ENDPOINT_LENGTH
  ) {
    throw new BadRequestException('Invalid push endpoint');
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestException('Invalid push endpoint');
  }

  if (url.protocol !== 'https:') {
    throw new BadRequestException('Push endpoint must use https');
  }
  if (url.username || url.password) {
    throw new BadRequestException('Invalid push endpoint');
  }
  if (url.port && url.port !== '443') {
    throw new BadRequestException('Invalid push endpoint');
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (isIP(host) !== 0 || host === 'localhost' || !host.includes('.')) {
    throw new BadRequestException('Invalid push endpoint');
  }

  const allowed = [...BUILTIN_PUSH_HOSTS, ...extraSuffixes].map((s) =>
    s.replace(/^\./, '').toLowerCase(),
  );
  if (!allowed.some((s) => host === s || host.endsWith('.' + s))) {
    throw new BadRequestException('Push service not supported');
  }

  return { endpoint: url.toString(), host };
}

/**
 * Multi-label public suffixes / shared-hosting domains that must never be an
 * allow-list entry: allowing them would let anyone who can register a name
 * beneath them receive our server-side requests.
 */
const BROAD_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.za',
  'co.in',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.br',
  'com.cn',
  'com.mx',
  'com.ng',
  'com.gh',
  'com.tr',
  'com.sg',
  'com.hk',
  'github.io',
  'gitlab.io',
  'herokuapp.com',
  'vercel.app',
  'netlify.app',
  'pages.dev',
  'workers.dev',
  'web.app',
  'firebaseapp.com',
  'appspot.com',
  'blogspot.com',
  'wordpress.com',
  'azurewebsites.net',
  'cloudfront.net',
  'amazonaws.com',
  'compute.amazonaws.com',
  'googleapis.com',
  'googleusercontent.com',
  'ngrok.io',
  'ngrok-free.app',
  'trycloudflare.com',
  'fly.dev',
  'onrender.com',
  'railway.app',
  'repl.co',
  'glitch.me',
]);

/**
 * An operator-supplied extra host suffix must be a registrable-looking domain:
 * at least two labels, valid characters, not a bare TLD and not a known public
 * suffix / shared hosting domain.
 */
export function isAcceptableExtraSuffix(raw: string): boolean {
  const s = raw.trim().toLowerCase().replace(/^\./, '').replace(/\.$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return false; // >= 2 labels
  if (BROAD_SUFFIXES.has(s)) return false;
  return true;
}
