import {
  LOGO_MAX_BYTES,
  LOGO_MAX_PX,
  LOGO_MIN_PX,
} from './promotions.constants';

/**
 * Affiliate URL rule: an absolute https URL with a real host, no embedded
 * credentials, no whitespace or control characters, at most 2048 chars.
 * `javascript:`, `data:`, `http:` and protocol-relative URLs are refused.
 * Returns the normalised URL, or null when invalid.
 */
export function normaliseAffiliateUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 2048) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f\\]/.test(s)) return null;
  if (!/^https:\/\//i.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host || !host.includes('.') || host.endsWith('.')) return null;
  if (host === 'localhost' || host.endsWith('.localhost')) return null;
  return u.toString();
}

export function isValidAffiliateUrl(raw: unknown): boolean {
  return normaliseAffiliateUrl(raw) !== null;
}

/** "Melbet Ghana!" -> "melbet-ghana"; empty when nothing usable is left. */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export type LogoMime = 'image/png' | 'image/jpeg' | 'image/webp';

export interface SniffedImage {
  mime: LogoMime;
  width: number;
  height: number;
}

/**
 * Identify a PNG / JPEG / WebP purely from its bytes (never the filename or
 * the declared Content-Type) and read its pixel size. Anything else (SVG,
 * GIF, HTML, a polyglot without a valid header) returns null.
 */
export function sniffImage(buf: Buffer): SniffedImage | null {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;

  // PNG: 8-byte signature, then the IHDR chunk (width, height big-endian).
  if (
    buf
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    if (buf.toString('latin1', 12, 16) !== 'IHDR') return null;
    return {
      mime: 'image/png',
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  }

  // JPEG: FF D8 FF, then walk the segments to the first SOFn frame header.
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      if (marker === 0xff) {
        i += 1; // fill byte
        continue;
      }
      if (
        marker === 0xd8 ||
        (marker >= 0xd0 && marker <= 0xd7) ||
        marker === 0x01
      ) {
        i += 2;
        continue;
      }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) return null;
      const isSof =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc;
      if (isSof) {
        return {
          mime: 'image/jpeg',
          height: buf.readUInt16BE(i + 5),
          width: buf.readUInt16BE(i + 7),
        };
      }
      if (marker === 0xda || marker === 0xd9) return null; // scan/end before a frame header
      i += 2 + len;
    }
    return null;
  }

  // WebP: RIFF....WEBP then a VP8 / VP8L / VP8X chunk.
  if (
    buf.toString('latin1', 0, 4) === 'RIFF' &&
    buf.toString('latin1', 8, 12) === 'WEBP' &&
    buf.length >= 30
  ) {
    const chunk = buf.toString('latin1', 12, 16);
    if (chunk === 'VP8X') {
      return {
        mime: 'image/webp',
        width: 1 + buf.readUIntLE(24, 3),
        height: 1 + buf.readUIntLE(27, 3),
      };
    }
    if (chunk === 'VP8L') {
      if (buf[20] !== 0x2f) return null;
      const b = buf.readUInt32LE(21);
      return {
        mime: 'image/webp',
        width: (b & 0x3fff) + 1,
        height: ((b >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === 'VP8 ') {
      // Key frame start code 9D 01 2A at offset 23.
      if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
      return {
        mime: 'image/webp',
        width: buf.readUInt16LE(26) & 0x3fff,
        height: buf.readUInt16LE(28) & 0x3fff,
      };
    }
    return null;
  }

  return null;
}

export type LogoCheck =
  | { ok: true; image: SniffedImage }
  | { ok: false; reason: 'empty' | 'too_large' | 'bad_type' | 'bad_size' };

/** Full logo rule: size cap, magic bytes (PNG/JPEG/WebP only) and pixel bounds. */
export function checkLogo(buf: Buffer | undefined | null): LogoCheck {
  if (!buf || buf.length === 0) return { ok: false, reason: 'empty' };
  if (buf.length > LOGO_MAX_BYTES) return { ok: false, reason: 'too_large' };
  const image = sniffImage(buf);
  if (!image) return { ok: false, reason: 'bad_type' };
  const inRange = (n: number) => n >= LOGO_MIN_PX && n <= LOGO_MAX_PX;
  if (!inRange(image.width) || !inRange(image.height)) {
    return { ok: false, reason: 'bad_size' };
  }
  return { ok: true, image };
}
