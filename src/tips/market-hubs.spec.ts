import { TipsService } from './tips.service';
import { TipStatus } from './entities/tip.entity';
import {
  MARKET_FILTERS,
  TIP_MARKETS,
  isTipMarket,
  marketCaseSql,
  marketWhere,
} from './market-hubs';
import { canonicalPick } from './markets';

function build(raws: unknown[][] = [], many: unknown[] = []) {
  const qbs: any[] = [];
  const repo: any = {
    createQueryBuilder: jest.fn(() => {
      const qb: any = {
        calls: [] as unknown[][],
        selects: [] as unknown[][],
        select: jest.fn(function (...a: unknown[]) {
          qb.selects.push(a);
          return qb;
        }),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn(function (...a: unknown[]) {
          qb.calls.push(a);
          return qb;
        }),
        andWhere: jest.fn(function (...a: unknown[]) {
          qb.calls.push(a);
          return qb;
        }),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        offset: jest.fn().mockReturnThis(),
        clone: jest.fn().mockReturnThis(),
        getCount: jest.fn().mockResolvedValue(0),
        getMany: jest.fn().mockResolvedValue(many),
        getRawMany: jest.fn().mockResolvedValue(raws[qbs.length] ?? []),
      };
      qbs.push(qb);
      return qb;
    }),
  };
  const store = new Map<string, unknown>();
  const cache: any = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const service = new TipsService(repo, {} as any, {} as any, cache);
  return { service, qbs, repo };
}
const where = (qb: any) => qb.calls.map((c: unknown[]) => String(c[0]));

describe('market hubs: keys and canonical mapping', () => {
  it('has the seven public hub keys, URL-safe', () => {
    expect(TIP_MARKETS).toEqual([
      'btts',
      'over-2-5',
      'under-2-5',
      'home-win',
      'away-win',
      'draw',
      'correct-score',
    ]);
    for (const k of TIP_MARKETS) expect(k).toMatch(/^[a-z0-9-]+$/);
    expect(isTipMarket('btts')).toBe(true);
    expect(isTipMarket('over-1-5')).toBe(false);
    expect(isTipMarket(undefined)).toBe(false);
  });

  it('each hub matches what the canonical model stores for typical input', () => {
    const cases: Array<[string, string, string]> = [
      ['GG', 'BTTS', 'btts'],
      ['O2.5', 'Goals', 'over-2-5'],
      ['Under 2.5 goals', '', 'under-2-5'],
      ['1', '1X2', 'home-win'],
      ['2', 'Full Time', 'away-win'],
      ['X', '', 'draw'],
      ['2-1', 'Correct Score', 'correct-score'],
    ];
    for (const [pick, cat, key] of cases) {
      const c = canonicalPick(pick, cat);
      const f = MARKET_FILTERS[key as keyof typeof MARKET_FILTERS];
      expect(c.category).toBe(f.category);
      if (f.pick) expect(c.pick).toBe(f.pick);
    }
  });

  it('marketWhere is parameterised and case-insensitive', () => {
    expect(marketWhere('over-2-5')).toEqual({
      sql: '(lower(tip.category) = :mktCategory AND lower(tip.pick) = :mktPick)',
      params: { mktCategory: 'full time goals', mktPick: 'over 2.5' },
    });
    expect(marketWhere('btts')).toEqual({
      sql: '(lower(tip.category) = :mktCategory)',
      params: { mktCategory: 'btts' },
    });
  });

  it('the CASE expression names every hub', () => {
    const sql = marketCaseSql();
    for (const k of TIP_MARKETS) expect(sql).toContain(`THEN '${k}'`);
    expect(sql.startsWith('CASE ')).toBe(true);
  });
});

describe('GET /tips?market=', () => {
  it('filters the feed by the hub and keys the cache on it', async () => {
    const { service, qbs, repo } = build();
    await service.findAll({ view: 'upcoming', market: 'btts' });
    expect(qbs[0].calls).toContainEqual([
      '(lower(tip.category) = :mktCategory)',
      { mktCategory: 'btts' },
    ]);
    await service.findAll({ view: 'upcoming', market: 'draw' });
    expect(repo.createQueryBuilder).toHaveBeenCalledTimes(2); // not served from the btts cache entry
  });

  it('no market = no market condition', async () => {
    const { service, qbs } = build();
    await service.findAll({ view: 'results' });
    expect(where(qbs[0]).some((w: string) => w.includes('mktCategory'))).toBe(
      false,
    );
  });
});

describe('GET /tips/facets markets', () => {
  it('lists every hub with counts (0-filled), ignoring the chosen market', async () => {
    const { service, qbs } = build([
      [],
      [],
      [
        { market: 'btts', count: 4 },
        { market: null, count: 9 },
        { market: 'draw', count: '2' },
      ],
    ]);
    const f = await service.getFacets({ view: 'results', market: 'btts' });
    expect(f.markets).toHaveLength(TIP_MARKETS.length);
    expect(f.markets[0]).toEqual({ market: 'btts', count: 4 });
    expect(f.markets.find((m) => m.market === 'draw')?.count).toBe(2);
    expect(f.markets.find((m) => m.market === 'home-win')?.count).toBe(0);
    // leagues and days honour the market; the markets query does not
    expect(where(qbs[0])).toContain('(lower(tip.category) = :mktCategory)');
    expect(where(qbs[1])).toContain('(lower(tip.category) = :mktCategory)');
    expect(where(qbs[2]).some((w: string) => w.includes('mktCategory'))).toBe(
      false,
    );
    // free tips only for anonymous callers
    expect(qbs[2].calls).toContainEqual(['tip.isVip = :vip', { vip: false }]);
  });
});

describe('GET /tips/teasers', () => {
  it('returns only match, league, kickoff and status of published pending VIP tips', async () => {
    const tip = {
      id: 't1',
      match: 'A vs B',
      league: 'Serie A',
      kickoffTime: new Date('2026-12-28T18:00:00Z'),
      status: TipStatus.PENDING,
      pick: 'Home win',
      odds: 1.9,
      category: 'Full Time',
      reasoning: 'secret',
    };
    const { service, qbs } = build([], [tip]);
    const r = await service.getTeasers({
      startDate: '2026-12-28',
      league: ' Serie A ',
    });
    const qb = qbs[0];
    expect(r.data).toEqual([
      {
        id: 't1',
        match: 'A vs B',
        league: 'Serie A',
        kickoffTime: tip.kickoffTime,
        status: TipStatus.PENDING,
      },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/Home win|secret|1\.9|Full Time/);
    expect(qb.selects[0][0]).not.toContain('tip.pick');
    expect(where(qb)).toEqual(
      expect.arrayContaining([
        'tip.isVip = true',
        'tip.status = :pending',
        '(tip.publishAt IS NULL OR tip.publishAt <= now())',
        'tip.league ILIKE :league',
      ]),
    );
    const range = qb.calls.find((c: unknown[]) =>
      String(c[0]).startsWith('tip.kickoffTime >='),
    )[1];
    expect(range.start.toISOString()).toBe('2026-12-28T00:00:00.000Z');
    expect(range.end.toISOString()).toBe('2026-12-28T23:59:59.999Z');
  });

  it('rejects a market filter and an oversized limit at the DTO', async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { plainToInstance } = require('class-transformer');
    const { validate } = require('class-validator');
    const { QueryTeasersDto } = require('./dto/query-teasers.dto');
    const { QueryTipsDto } = require('./dto/query-tips.dto');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const errs = await validate(
      plainToInstance(QueryTeasersDto, { limit: '99' }),
    );
    expect(errs.map((e: { property: string }) => e.property)).toContain(
      'limit',
    );
    const ok = await validate(
      plainToInstance(QueryTipsDto, { market: 'over-2-5' }),
    );
    expect(ok).toEqual([]);
    const bad = await validate(
      plainToInstance(QueryTipsDto, { market: 'over-9' }),
    );
    expect(bad.map((e: { property: string }) => e.property)).toContain(
      'market',
    );
  });
});
