import {
  allowedInCountry,
  arrangeForPlacement,
  clickUrlFor,
  filterEligible,
  inDateWindow,
  PartnerSnapshot,
  toPublicPromo,
  visitorHash,
  weightedPick,
} from './promo-selection';
import { clientCountry } from '../common/client-ip';

const NOW = new Date('2027-03-10T12:00:00Z');

export function snap(over: Partial<PartnerSnapshot> = {}): PartnerSnapshot {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: '1xBet',
    slug: '1xbet',
    logoHash: null,
    logoWidth: null,
    logoHeight: null,
    promoCode: 'SSB',
    bonusHeadline: '200% up to GHS 1,000',
    bonusTerms: null,
    paymentMethods: [],
    countries: [],
    weight: 10,
    sortOrder: 0,
    startsAt: null,
    endsAt: null,
    ...over,
  };
}

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('date window', () => {
  it('honours start (inclusive) and end (exclusive), open when null', () => {
    expect(inDateWindow({ startsAt: null, endsAt: null }, NOW)).toBe(true);
    expect(
      inDateWindow({ startsAt: '2027-03-10T12:00:00Z', endsAt: null }, NOW),
    ).toBe(true);
    expect(
      inDateWindow({ startsAt: '2027-03-11T00:00:00Z', endsAt: null }, NOW),
    ).toBe(false);
    expect(
      inDateWindow({ startsAt: null, endsAt: '2027-03-10T12:00:00Z' }, NOW),
    ).toBe(false);
    expect(
      inDateWindow({ startsAt: null, endsAt: new Date('2027-04-01') }, NOW),
    ).toBe(true);
  });
});

describe('country targeting', () => {
  it('empty list = everywhere, including unknown country', () => {
    expect(allowedInCountry([], null)).toBe(true);
    expect(allowedInCountry([], 'GH')).toBe(true);
  });
  it('a restricted offer needs a known, listed country', () => {
    expect(allowedInCountry(['GH', 'NG'], 'GH')).toBe(true);
    expect(allowedInCountry(['GH', 'NG'], 'KE')).toBe(false);
    expect(allowedInCountry(['GH'], null)).toBe(false);
  });

  it('filterEligible combines country and dates', () => {
    const list = [
      snap({ id: 'a', countries: ['GH'] }),
      snap({ id: 'b', countries: ['NG'] }),
      snap({ id: 'c' }),
      snap({ id: 'd', endsAt: '2027-03-01T00:00:00Z' }),
      snap({ id: 'e', startsAt: '2027-04-01T00:00:00Z' }),
    ];
    expect(filterEligible(list, 'GH', NOW).map((p) => p.id)).toEqual([
      'a',
      'c',
    ]);
    expect(filterEligible(list, null, NOW).map((p) => p.id)).toEqual(['c']);
  });
});

describe('visitor country header trust', () => {
  const SECRET = 's'.repeat(40);
  it('uses X-SSR-Client-Country only with a valid SSR secret', () => {
    expect(
      clientCountry(
        {
          headers: {
            'x-ssr-auth': SECRET,
            'x-ssr-client-country': 'gh',
            'cf-ipcountry': 'US',
          },
        },
        SECRET,
      ),
    ).toBe('GH');
    // Forged by a browser: the SSR header is ignored; CF-IPCountry only
    // counts when TRUST_CF_IPCOUNTRY is on.
    const forged = {
      headers: {
        'x-ssr-auth': 'wrong',
        'x-ssr-client-country': 'GH',
        'cf-ipcountry': 'KE',
      },
    };
    expect(clientCountry(forged, SECRET)).toBeNull();
    expect(clientCountry(forged, SECRET, true)).toBe('KE');
    // No secret configured: never trusted.
    expect(
      clientCountry(
        { headers: { 'x-ssr-auth': SECRET, 'x-ssr-client-country': 'GH' } },
        undefined,
      ),
    ).toBeNull();
  });

  it('valid SSR call without a forwarded country is unknown (not the server location)', () => {
    expect(
      clientCountry(
        { headers: { 'x-ssr-auth': SECRET, 'cf-ipcountry': 'US' } },
        SECRET,
        true,
      ),
    ).toBeNull();
  });

  it('CF-IPCountry is ignored unless TRUST_CF_IPCOUNTRY is on (API not behind Cloudflare)', () => {
    const req = { headers: { 'cf-ipcountry': 'GH' } };
    expect(clientCountry(req, SECRET)).toBeNull();
    expect(clientCountry(req, SECRET, false)).toBeNull();
    expect(clientCountry(req, SECRET, true)).toBe('GH');
  });

  it('treats XX / T1 / junk as unknown', () => {
    for (const v of ['XX', 'T1', 'GHA', '', '1x']) {
      expect(
        clientCountry({ headers: { 'cf-ipcountry': v } }, undefined, true),
      ).toBe(null);
      expect(
        clientCountry(
          { headers: { 'x-ssr-auth': SECRET, 'x-ssr-client-country': v } },
          SECRET,
        ),
      ).toBe(null);
    }
  });
});

describe('weighted rotation', () => {
  it('returns distinct items, capped at count', () => {
    const items = [
      snap({ id: 'a' }),
      snap({ id: 'b' }),
      snap({ id: 'c' }),
      snap({ id: 'd' }),
    ];
    const out = weightedPick(items, 3, rng(1));
    expect(out).toHaveLength(3);
    expect(new Set(out.map((p) => p.id)).size).toBe(3);
    expect(weightedPick(items, 10, rng(2))).toHaveLength(4);
    expect(weightedPick([], 3)).toEqual([]);
  });

  it('picks first in proportion to weight (30 vs 10 is about 3:1)', () => {
    const items = [
      snap({ id: 'heavy', weight: 30 }),
      snap({ id: 'light', weight: 10 }),
    ];
    const r = rng(42);
    let heavy = 0;
    const N = 20_000;
    for (let i = 0; i < N; i++) {
      if (weightedPick(items, 1, r)[0].id === 'heavy') heavy++;
    }
    expect(heavy / N).toBeGreaterThan(0.72);
    expect(heavy / N).toBeLessThan(0.78);
  });

  it('every partner with weight gets a turn (rotation)', () => {
    const items = [snap({ id: 'a' }), snap({ id: 'b' }), snap({ id: 'c' })];
    const r = rng(7);
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(weightedPick(items, 1, r)[0].id);
    expect(seen).toEqual(new Set(['a', 'b', 'c']));
  });

  it('bookmakers/footer use the admin order, not rotation', () => {
    const items = [
      snap({ id: 'b', name: 'B', sortOrder: 2 }),
      snap({ id: 'a', name: 'A', sortOrder: 1 }),
      snap({ id: 'c', name: 'C', sortOrder: 3 }),
    ];
    expect(
      arrangeForPlacement('bookmakers', items, () => 0.5).map((p) => p.id),
    ).toEqual(['a', 'b', 'c']);
    expect(arrangeForPlacement('home', items, rng(3))).toHaveLength(1);
    expect(arrangeForPlacement('tip_line', items, rng(3))).toHaveLength(3);
  });
});

describe('public shape', () => {
  it('never exposes the affiliate URL; links go through /api/go', () => {
    const p = toPublicPromo(
      snap({ logoHash: 'abcdef0123456789', logoWidth: 240, logoHeight: 80 }),
      'tip_line',
      '22222222-2222-4222-8222-222222222222',
    );
    expect(p).not.toHaveProperty('affiliateUrl');
    expect(p.clickUrl).toBe(
      '/api/go/1xbet?p=tip_line&t=22222222-2222-4222-8222-222222222222',
    );
    expect(p.logoUrl).toBe(
      '/api/promotions/logo/11111111-1111-4111-8111-111111111111/abcdef0123456789',
    );
    expect(clickUrlFor('melbet', 'home')).toBe('/api/go/melbet?p=home');
  });
});

describe('visitor hash (no raw IP)', () => {
  const secret = 'x'.repeat(48);
  it('is stable within a UTC day and rotates the next day', () => {
    const a = visitorHash(
      '41.66.1.2',
      secret,
      new Date('2027-03-10T01:00:00Z'),
    );
    const b = visitorHash(
      '41.66.1.2',
      secret,
      new Date('2027-03-10T23:59:00Z'),
    );
    const c = visitorHash(
      '41.66.1.2',
      secret,
      new Date('2027-03-11T00:00:01Z'),
    );
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain('41.66');
  });
  it('depends on the server secret', () => {
    expect(visitorHash('1.2.3.4', secret, NOW)).not.toBe(
      visitorHash('1.2.3.4', 'y'.repeat(48), NOW),
    );
  });
});
