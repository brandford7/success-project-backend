import {
  checkLogo,
  isValidAffiliateUrl,
  normaliseAffiliateUrl,
  slugify,
  sniffImage,
} from './promo-validation';
import { LOGO_MAX_BYTES } from './promotions.constants';

// --- tiny valid image headers -------------------------------------------------

function png(w: number, h: number, pad = 0): Buffer {
  const b = Buffer.alloc(33 + pad);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

function jpeg(w: number, h: number): Buffer {
  // SOI, APP0 (len 16), SOF0 (len 17)
  const app0 = Buffer.alloc(18);
  app0[0] = 0xff;
  app0[1] = 0xe0;
  app0.writeUInt16BE(16, 2);
  const sof = Buffer.alloc(19);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(h, 5);
  sof.writeUInt16BE(w, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(8)]);
}

function webpVp8x(w: number, h: number): Buffer {
  const b = Buffer.alloc(40);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(32, 4);
  b.write('WEBP', 8, 'latin1');
  b.write('VP8X', 12, 'latin1');
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
}

function webpVp8l(w: number, h: number): Buffer {
  const b = Buffer.alloc(40);
  b.write('RIFF', 0, 'latin1');
  b.write('WEBP', 8, 'latin1');
  b.write('VP8L', 12, 'latin1');
  b[20] = 0x2f;
  b.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 21);
  return b;
}

describe('affiliate URL validation', () => {
  it.each([
    'https://refpa.example.com/L?tag=s_123&site=ssb',
    'https://melbet.com/en?ref=abc',
    '  https://1xbet.com/  ',
  ])('accepts %s', (u) => {
    expect(isValidAffiliateUrl(u)).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://1xbet.com/',
    '//1xbet.com/',
    'ftp://1xbet.com/',
    'https://user:pass@1xbet.com/',
    'https://localhost/x',
    'https://intranet/x',
    'https://1xbet.com/a b',
    'https://1xbet.com/\nSet-Cookie:x',
    'https:\\\\evil.com',
    '',
    `https://a.com/${'x'.repeat(2050)}`,
    42,
    null,
  ])('rejects %p', (u) => {
    expect(isValidAffiliateUrl(u)).toBe(false);
  });

  it('normalises (trims) the stored value', () => {
    expect(normaliseAffiliateUrl(' https://Melbet.com/x ')).toBe(
      'https://melbet.com/x',
    );
  });
});

describe('slugify', () => {
  it('makes URL-safe slugs', () => {
    expect(slugify('1xBet')).toBe('1xbet');
    expect(slugify('Melbet Ghana!')).toBe('melbet-ghana');
    expect(slugify('  Fansport ')).toBe('fansport');
    expect(slugify('Ça va')).toBe('ca-va');
    expect(slugify('!!!')).toBe('');
  });
});

describe('logo validation (magic bytes)', () => {
  it('reads PNG, JPEG and WebP sizes from the bytes', () => {
    expect(sniffImage(png(240, 80))).toEqual({
      mime: 'image/png',
      width: 240,
      height: 80,
    });
    expect(sniffImage(jpeg(300, 100))).toEqual({
      mime: 'image/jpeg',
      width: 300,
      height: 100,
    });
    expect(sniffImage(webpVp8x(400, 120))).toEqual({
      mime: 'image/webp',
      width: 400,
      height: 120,
    });
    expect(sniffImage(webpVp8l(64, 32))).toEqual({
      mime: 'image/webp',
      width: 64,
      height: 32,
    });
  });

  it('refuses SVG, HTML, GIF and junk whatever they are called', () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const html = Buffer.from('<!doctype html><html><body>hi</body></html>');
    const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(30)]);
    for (const b of [svg, html, gif, Buffer.alloc(64)]) {
      expect(sniffImage(b)).toBeNull();
      expect(checkLogo(b)).toEqual({ ok: false, reason: 'bad_type' });
    }
  });

  it('refuses a PNG signature without an IHDR chunk', () => {
    const b = png(100, 50);
    b.write('ABCD', 12, 'latin1');
    expect(sniffImage(b)).toBeNull();
  });

  it('enforces the 200 KB cap before parsing', () => {
    expect(checkLogo(png(100, 50, LOGO_MAX_BYTES))).toEqual({
      ok: false,
      reason: 'too_large',
    });
    expect(checkLogo(png(100, 50, LOGO_MAX_BYTES - 40)).ok).toBe(true);
  });

  it('enforces pixel bounds and refuses empty files', () => {
    expect(checkLogo(png(8, 8))).toEqual({ ok: false, reason: 'bad_size' });
    expect(checkLogo(png(5000, 100))).toEqual({
      ok: false,
      reason: 'bad_size',
    });
    expect(checkLogo(Buffer.alloc(0))).toEqual({ ok: false, reason: 'empty' });
    expect(checkLogo(undefined)).toEqual({ ok: false, reason: 'empty' });
  });
});
