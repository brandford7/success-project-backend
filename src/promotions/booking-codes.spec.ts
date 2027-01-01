import {
  BookingCodeRow,
  BookingPartnerInfo,
  BookingTipInfo,
  buildSlips,
  codeMatchesQuery,
  earliestKickoff,
  isBookingPlacement,
  isCodeLive,
  normaliseBookingCode,
  productOdds,
  SlipQuery,
} from './booking-codes';
import { isClickPlacement } from './promotions.constants';

const NOW = new Date('2027-03-10T12:00:00Z');
const H = 3_600_000;
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const T1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const T2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function partner(over: Partial<BookingPartnerInfo> = {}): BookingPartnerInfo {
  return {
    id: P1,
    name: '1xBet',
    slug: '1xbet',
    active: true,
    countries: [],
    startsAt: null,
    endsAt: null,
    sortOrder: 0,
    logoHash: null,
    logoWidth: null,
    logoHeight: null,
    promoCode: '1XBSUCCESS',
    ...over,
  };
}

function tip(id: string, over: Partial<BookingTipInfo> = {}): BookingTipInfo {
  return {
    id,
    match: `Match ${id.slice(0, 4)}`,
    league: 'Premier League',
    pick: 'Home win',
    odds: 1.8,
    kickoffTime: new Date(NOW.getTime() + 3 * H),
    isVip: false,
    status: 'pending',
    ...over,
  };
}

function code(over: Partial<BookingCodeRow> = {}): BookingCodeRow {
  return {
    id: 'code-1',
    partnerId: P1,
    code: 'ABC123',
    label: "Today's free tips",
    tipIds: [T1, T2],
    totalOdds: 3.24,
    validUntil: new Date(NOW.getTime() + 3 * H),
    isVip: false,
    createdAt: NOW,
    ...over,
  };
}

const q = (over: Partial<SlipQuery> = {}): SlipQuery => ({
  placement: 'home',
  tipId: null,
  country: 'GH',
  vip: false,
  now: NOW,
  ...over,
});

const partners = (...ps: BookingPartnerInfo[]) =>
  new Map(ps.map((p) => [p.id, p]));
const tips = (...ts: BookingTipInfo[]) => new Map(ts.map((t) => [t.id, t]));

describe('booking codes: rules', () => {
  it('normalises codes typed with spaces and refuses anything else', () => {
    expect(normaliseBookingCode(' AB C12 3 ')).toBe('ABC123');
    expect(normaliseBookingCode('ab')).toBeNull();
    expect(normaliseBookingCode('ABC<script>')).toBeNull();
    expect(normaliseBookingCode('A'.repeat(41))).toBeNull();
    expect(normaliseBookingCode(42)).toBeNull();
  });

  it('valid until defaults to the earliest kickoff', () => {
    const d = earliestKickoff([
      { kickoffTime: new Date(NOW.getTime() + 5 * H) },
      { kickoffTime: new Date(NOW.getTime() + 2 * H).toISOString() },
    ]);
    expect(d!.getTime()).toBe(NOW.getTime() + 2 * H);
    expect(earliestKickoff([])).toBeNull();
  });

  it('total odds are the product of the posted odds, 2 decimals', () => {
    expect(productOdds([1.8, 1.8])).toBe(3.24);
    expect(productOdds(['1.50', 2])).toBe(3);
    expect(productOdds([])).toBeNull();
    expect(productOdds([1.5, 0.9])).toBeNull();
  });

  it('a code is live only before validUntil', () => {
    expect(isCodeLive({ validUntil: new Date(NOW.getTime() + 1) }, NOW)).toBe(
      true,
    );
    expect(isCodeLive({ validUntil: NOW }, NOW)).toBe(false);
    expect(isCodeLive({ validUntil: new Date(NOW.getTime() - H) }, NOW)).toBe(
      false,
    );
  });

  it('placements: booking and reward are click-only placements', () => {
    expect(isBookingPlacement('tip')).toBe(true);
    expect(isBookingPlacement('footer')).toBe(false);
    expect(isClickPlacement('booking')).toBe(true);
    expect(isClickPlacement('reward')).toBe(true);
    expect(isClickPlacement('tip_line')).toBe(true);
    expect(isClickPlacement('elsewhere')).toBe(false);
  });

  it('VIP codes never match a viewer without VIP, in any placement', () => {
    for (const placement of [
      'home',
      'today',
      'dashboard',
      'tip',
      'vip',
    ] as const) {
      expect(
        codeMatchesQuery(
          { isVip: true, tipIds: [T1] },
          { placement, tipId: T1, vip: false },
        ),
      ).toBe(false);
    }
    expect(
      codeMatchesQuery(
        { isVip: true, tipIds: [T1] },
        { placement: 'vip', tipId: null, vip: true },
      ),
    ).toBe(true);
    // the free slip places carry free codes only, even for a VIP
    expect(
      codeMatchesQuery(
        { isVip: true, tipIds: [T1] },
        { placement: 'home', tipId: null, vip: true },
      ),
    ).toBe(false);
  });
});

describe('booking codes: buildSlips', () => {
  it('groups one code per bookmaker into one slip, partners in admin order', () => {
    const slips = buildSlips(
      [
        code({ id: 'c1', partnerId: P1, code: 'X1' }),
        code({ id: 'c2', partnerId: P2, code: 'M2', tipIds: [T2, T1] }),
      ],
      partners(
        partner({ sortOrder: 1 }),
        partner({ id: P2, name: 'Melbet', slug: 'melbet', sortOrder: 0 }),
      ),
      tips(tip(T1), tip(T2)),
      q(),
    );
    expect(slips).toHaveLength(1);
    expect(slips[0].codes.map((c) => c.code)).toEqual(['M2', 'X1']);
    expect(slips[0].tips.map((t) => t.id).sort()).toEqual([T1, T2].sort());
    expect(slips[0].totalOdds).toBe(3.24);
  });

  it('click links go through /go with p=booking and never carry the affiliate URL', () => {
    const [slip] = buildSlips(
      [code()],
      partners(partner()),
      tips(tip(T1), tip(T2)),
      q({ placement: 'tip', tipId: T1 }),
    );
    expect(slip.codes[0].clickUrl).toBe(`/api/go/1xbet?p=booking&t=${T1}`);
    expect(JSON.stringify(slip)).not.toContain('affiliate');
  });

  it('expired codes are not shown', () => {
    expect(
      buildSlips(
        [code({ validUntil: new Date(NOW.getTime() - 1) })],
        partners(partner()),
        tips(tip(T1), tip(T2)),
        q(),
      ),
    ).toEqual([]);
  });

  it('country filter: a restricted partner shows only in its countries, never for an unknown country', () => {
    const run = (country: string | null) =>
      buildSlips(
        [code()],
        partners(partner({ countries: ['GH', 'NG'] })),
        tips(tip(T1), tip(T2)),
        q({ country }),
      );
    expect(run('GH')).toHaveLength(1);
    expect(run('KE')).toEqual([]);
    expect(run(null)).toEqual([]);
  });

  it('inactive or out-of-window partners are not shown', () => {
    const t = tips(tip(T1), tip(T2));
    expect(
      buildSlips([code()], partners(partner({ active: false })), t, q()),
    ).toEqual([]);
    expect(
      buildSlips(
        [code()],
        partners(partner({ endsAt: new Date(NOW.getTime() - H) })),
        t,
        q(),
      ),
    ).toEqual([]);
  });

  it('VIP slips are hidden from non-VIP viewers (and VIP tips never leak through a free code)', () => {
    const vipCode = code({ id: 'v', isVip: true, tipIds: [TV] });
    const t = tips(tip(T1), tip(T2), tip(TV, { isVip: true }));
    expect(
      buildSlips([vipCode], partners(partner()), t, q({ placement: 'vip' })),
    ).toEqual([]);
    expect(
      buildSlips(
        [vipCode],
        partners(partner()),
        t,
        q({ placement: 'tip', tipId: TV }),
      ),
    ).toEqual([]);
    // a (mis-flagged) free code holding a VIP tip is dropped for non-VIP viewers
    const bad = code({ id: 'bad', tipIds: [T1, TV] });
    expect(buildSlips([bad], partners(partner()), t, q())).toEqual([]);
    // the VIP member sees the VIP slip on the VIP page
    const vip = buildSlips(
      [vipCode],
      partners(partner()),
      t,
      q({ placement: 'vip', vip: true }),
    );
    expect(vip).toHaveLength(1);
    expect(vip[0].isVip).toBe(true);
  });

  it('a code whose tip is withdrawn or not published (missing from the tip map) is dropped', () => {
    expect(
      buildSlips([code()], partners(partner()), tips(tip(T1)), q()),
    ).toEqual([]);
  });

  it('tip placement returns only codes containing that tip', () => {
    const other = code({ id: 'o', code: 'OTHER', tipIds: [T2] });
    const slips = buildSlips(
      [code({ tipIds: [T1] }), other],
      partners(partner()),
      tips(tip(T1), tip(T2)),
      q({ placement: 'tip', tipId: T1 }),
    );
    expect(slips).toHaveLength(1);
    expect(slips[0].codes[0].code).toBe('ABC123');
  });
});
