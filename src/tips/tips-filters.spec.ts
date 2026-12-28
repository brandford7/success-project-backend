import { TipsService } from './tips.service';
import { TipStatus } from './entities/tip.entity';
import { User } from '../users/entities/user.entity';

function build(raw: { leagues?: unknown[]; days?: unknown[] } = {}) {
  const qbs: any[] = [];
  const makeQb = () => {
    const qb: any = {
      calls: [] as unknown[][],
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn(function (this: any, ...a: unknown[]) {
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
      getMany: jest.fn().mockResolvedValue([]),
      getRawMany: jest.fn(),
    };
    qbs.push(qb);
    return qb;
  };
  const repo: any = { createQueryBuilder: jest.fn(() => makeQb()) };
  const store = new Map<string, unknown>();
  const cache: any = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const service = new TipsService(repo, {} as any, {} as any, cache);
  // facets: 1st raw query = leagues, 2nd = days
  repo.createQueryBuilder.mockImplementation(() => {
    const qb = makeQb();
    const idx = qbs.length - 1;
    qb.getRawMany.mockResolvedValue(
      idx % 2 === 0 ? (raw.leagues ?? []) : (raw.days ?? []),
    );
    return qb;
  });
  return { service, qbs, repo };
}

const vip = () =>
  Object.assign(new User(), {
    id: 'v',
    roles: [{ name: 'user' }],
    isVip: true,
    vipExpiresAt: new Date(Date.now() + 86_400_000),
  });

const where = (qb: any) => qb.calls.map((c: unknown[]) => String(c[0]));

describe('tips feed: views, search, ordering', () => {
  it('upcoming = pending only, soonest first', async () => {
    const { service, qbs } = build();
    await service.findAll({ view: 'upcoming' });
    const qb = qbs[0];
    expect(qb.calls).toContainEqual([
      'tip.status IN (:...statuses)',
      { statuses: [TipStatus.PENDING] },
    ]);
    expect(qb.orderBy).toHaveBeenCalledWith('tip.kickoffTime', 'ASC');
  });

  it('results = won/lost/void, most recent first', async () => {
    const { service, qbs } = build();
    await service.findAll({ view: 'results' });
    expect(qbs[0].calls).toContainEqual([
      'tip.status IN (:...statuses)',
      { statuses: [TipStatus.WON, TipStatus.LOST, TipStatus.VOID] },
    ]);
    expect(qbs[0].orderBy).toHaveBeenCalledWith('tip.kickoffTime', 'DESC');
  });

  it('a status outside the view matches nothing (predictable, no silent widening)', async () => {
    const { service, qbs } = build();
    await service.findAll({ view: 'upcoming', status: TipStatus.WON });
    expect(where(qbs[0])).toContain('1 = 0');
  });

  it('legacy: status=won without view also reads newest first; no params keeps soonest first', async () => {
    const a = build();
    await a.service.findAll({ status: TipStatus.WON });
    expect(a.qbs[0].orderBy).toHaveBeenCalledWith('tip.kickoffTime', 'DESC');
    const b = build();
    await b.service.findAll({});
    expect(b.qbs[0].orderBy).toHaveBeenCalledWith('tip.kickoffTime', 'ASC');
  });

  it('search escapes LIKE wildcards and ignores 1-char input', async () => {
    const { service, qbs } = build();
    await service.findAll({ search: '  Man_U%  ' });
    expect(qbs[0].calls).toContainEqual([
      'tip.match ILIKE :search',
      { search: '%man\\_u\\%%' },
    ]);
    const b = build();
    await b.service.findAll({ search: 'x' });
    expect(where(b.qbs[0])).not.toContain('tip.match ILIKE :search');
  });

  it('searchIn=teams_league matches the match text or the league (admin list)', async () => {
    const { service, qbs } = build();
    await service.findAll({ search: 'Premier', searchIn: 'teams_league' });
    expect(qbs[0].calls).toContainEqual([
      '(tip.match ILIKE :search OR tip.league ILIKE :search)',
      { search: '%premier%' },
    ]);
    expect(where(qbs[0])).not.toContain('tip.match ILIKE :search');
  });

  it('league-only match: "prem" finds Premier League tips (partial, case-insensitive)', async () => {
    const { service, qbs } = build();
    await service.findAll({ search: 'PREM', searchIn: 'teams_league' });
    const call = qbs[0].calls.find((c: unknown[]) =>
      String(c[0]).includes('tip.league ILIKE :search'),
    );
    expect(call).toBeDefined();
    const pattern = (call[1] as { search: string }).search;
    expect(pattern).toBe('%prem%');
    // the same pattern, read as Postgres ILIKE, matches the league but not the teams
    const ilike = (value: string, p: string) =>
      new RegExp(
        '^' +
          p
            .split('%')
            .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*') +
          '$',
        'i',
      ).test(value);
    expect(ilike('Premier League', pattern)).toBe(true);
    expect(ilike('Ghana Premier League', pattern)).toBe(true);
    expect(ilike('Arsenal vs Chelsea', pattern)).toBe(false);
  });

  it('searchIn is part of the cache key (team-only and team+league results never mix)', async () => {
    const { service, qbs } = build();
    await service.findAll({ search: 'Premier' });
    await service.findAll({ search: 'Premier', searchIn: 'teams_league' });
    // the second call is not a cache hit: it builds its own query
    expect(qbs.length).toBe(2);
    expect(where(qbs[1])).toContain(
      '(tip.match ILIKE :search OR tip.league ILIKE :search)',
    );
  });

  it('searchIn without a usable search adds no condition', async () => {
    const { service, qbs } = build();
    await service.findAll({ searchIn: 'teams_league' });
    expect(where(qbs[0]).some((w: string) => w.includes(':search'))).toBe(
      false,
    );
  });
});

describe('GET /tips/facets', () => {
  it('returns leagues (country when unambiguous) and 15 UTC days with zero-fill', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { service } = build({
      leagues: [
        { league: 'Ghana Premier League', count: 5, country: 'Ghana' },
        { league: 'Premier League', count: 5, country: null },
      ],
      days: [{ date: today, count: 3 }],
    });
    const f = await service.getFacets({ view: 'upcoming' });
    expect(f.timezone).toBe('UTC');
    expect(f.total).toBe(10);
    expect(f.leagues[1]).toEqual({
      league: 'Premier League',
      country: null,
      count: 5,
    });
    expect(f.days).toHaveLength(15);
    expect(f.days[7]).toEqual({ date: today, count: 3 });
    expect(f.days[0].count).toBe(0);
  });

  it('non-entitled callers count FREE tips only, even with ?isVip=true; league counts ignore the chosen league; day counts ignore dates', async () => {
    const { service, qbs } = build();
    await service.getFacets({
      isVip: true,
      league: 'Serie A',
      startDate: '2026-12-25',
      endDate: '2026-12-25',
    });
    const [leaguesQb, daysQb] = qbs;
    for (const qb of [leaguesQb, daysQb]) {
      expect(qb.calls).toContainEqual(['tip.isVip = :vip', { vip: false }]);
    }
    expect(where(leaguesQb)).not.toContain('tip.league ILIKE :league');
    expect(where(leaguesQb)).toContain('tip.kickoffTime >= :start');
    expect(where(daysQb)).toContain('tip.league ILIKE :league');
    expect(where(daysQb)).not.toContain('tip.kickoffTime >= :start');
  });

  it('VIP callers may count VIP tips; results are cached per tier', async () => {
    const { service, qbs, repo } = build();
    await service.getFacets({ isVip: true }, vip());
    expect(qbs[0].calls).toContainEqual(['tip.isVip = :vip', { vip: true }]);
    await service.getFacets({ isVip: true }, vip());
    expect(repo.createQueryBuilder).toHaveBeenCalledTimes(3); // leagues, days, markets; second call cached
  });
});

describe('scheduled tips never leak to non-admin reads', () => {
  const PUB = '(tip.publishAt IS NULL OR tip.publishAt <= now())';
  it('feed and facets apply the published rule for anonymous and VIP callers', async () => {
    for (const u of [undefined, vip()]) {
      const a = build();
      await a.service.findAll({}, u);
      expect(where(a.qbs[0])).toContain(PUB);
      const b = build();
      await b.service.getFacets({}, u);
      expect(where(b.qbs[0])).toContain(PUB);
      expect(where(b.qbs[1])).toContain(PUB);
    }
  });
  it('admins see scheduled tips (no published rule)', async () => {
    const admin = Object.assign(new User(), {
      id: 'a',
      roles: [{ name: 'admin' }],
    });
    const a = build();
    await a.service.findAll({}, admin);
    expect(where(a.qbs[0])).not.toContain(PUB);
  });
});

describe('QueryTipsDto.searchIn', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { plainToInstance } = require('class-transformer');
  const { validate } = require('class-validator');
  const { QueryTipsDto } = require('./dto/query-tips.dto');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const errorsFor = async (searchIn: unknown) =>
    (await validate(plainToInstance(QueryTipsDto, { searchIn }))).map(
      (e: { property: string }) => e.property,
    );

  it('accepts teams and teams_league, rejects anything else', async () => {
    expect(await errorsFor('teams')).toEqual([]);
    expect(await errorsFor('teams_league')).toEqual([]);
    expect(await errorsFor('league')).toContain('searchIn');
  });
});
