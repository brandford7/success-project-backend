import { LeaderboardService, maskIdentifier } from './leaderboard.service';
import { LeaderboardPeriod } from './entities/leaderboard-entry.entity';

describe('maskIdentifier', () => {
  it('never exposes a full email', () => {
    expect(maskIdentifier('jonathan@example.com', null)).toBe('jo***');
    expect(maskIdentifier('jonathan@example.com', null)).not.toContain('@');
  });
  it('masks phone numbers to the last 3 digits', () => {
    expect(maskIdentifier(null, '+233201234567')).toBe('***567');
  });
  it('falls back to a neutral label', () => {
    expect(maskIdentifier(null, null)).toBe('Player');
  });
});

describe('LeaderboardService.periodKeyFor', () => {
  const svc = new LeaderboardService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );

  it('uses a constant key for all-time', () => {
    expect(svc.periodKeyFor(LeaderboardPeriod.ALL_TIME)).toBe('all');
  });

  it('buckets monthly by UTC year-month', () => {
    expect(
      svc.periodKeyFor(
        LeaderboardPeriod.MONTHLY,
        new Date('2026-11-13T10:00:00Z'),
      ),
    ).toBe('2026-11');
  });

  it('buckets weekly by ISO week (matching Postgres IYYY-"W"IW)', () => {
    expect(
      svc.periodKeyFor(
        LeaderboardPeriod.WEEKLY,
        new Date('2026-11-13T10:00:00Z'),
      ),
    ).toBe('2026-W46');
    // ISO year boundary: Jan 1 2027 (a Friday) belongs to 2026-W53
    expect(
      svc.periodKeyFor(
        LeaderboardPeriod.WEEKLY,
        new Date('2027-01-01T12:00:00Z'),
      ),
    ).toBe('2026-W53');
    // Monday starts a new week
    expect(
      svc.periodKeyFor(
        LeaderboardPeriod.WEEKLY,
        new Date('2026-11-16T00:00:00Z'),
      ),
    ).toBe('2026-W47');
  });
});

describe('LeaderboardService.getPage', () => {
  function build(rows: unknown[]) {
    const store = new Map<string, unknown>();
    const cache: any = {
      get: jest.fn((k: string) => Promise.resolve(store.get(k))),
      set: jest.fn((k: string, v: unknown) => {
        store.set(k, v);
        return Promise.resolve();
      }),
    };
    const entries: any = { count: jest.fn().mockResolvedValue(rows.length) };
    const dataSource: any = { query: jest.fn().mockResolvedValue(rows) };
    const svc = new LeaderboardService(entries, dataSource, {} as any, cache);
    return { svc, dataSource, entries };
  }

  it('serves repeat reads from cache without hitting the database', async () => {
    const { svc, dataSource } = build([
      {
        position: 1,
        rank: 1,
        points: 50,
        userId: 'u1',
        email: 'alice@x.co',
        phone: null,
        tied: false,
      },
    ]);
    const first: any = await svc.getPage(LeaderboardPeriod.ALL_TIME, 1, 20);
    await svc.getPage(LeaderboardPeriod.ALL_TIME, 1, 20);

    expect(dataSource.query).toHaveBeenCalledTimes(1);
    expect(first.data[0]).toEqual({
      rank: 1,
      position: 1,
      tied: false,
      points: 50,
      userId: 'u1',
      displayName: 'al***',
    });
    // Position-range paging (no OFFSET): positions 1..20 for page 1.
    const [sql, params] = dataSource.query.mock.calls[0];
    expect(sql).toContain('e.rank > $3 AND e.rank <= $4');
    expect(params).toEqual(['all_time', 'all', 0, 20]);
  });

  it('shows competition ranks for ties (1, 2, =3, =3, 5) with stable positions', async () => {
    // What the SQL returns for points 90, 70, 28, 28, 5.
    const { svc, dataSource } = build([
      {
        position: 1,
        rank: 1,
        points: 90,
        userId: 'a',
        email: 'aa@x.co',
        phone: null,
        tied: false,
      },
      {
        position: 2,
        rank: 2,
        points: 70,
        userId: 'b',
        email: 'bb@x.co',
        phone: null,
        tied: false,
      },
      {
        position: 3,
        rank: 3,
        points: 28,
        userId: 'c',
        email: 'cc@x.co',
        phone: null,
        tied: true,
      },
      {
        position: 4,
        rank: 3,
        points: 28,
        userId: 'd',
        email: 'dd@x.co',
        phone: null,
        tied: true,
      },
      {
        position: 5,
        rank: 5,
        points: 5,
        userId: 'e',
        email: 'ee@x.co',
        phone: null,
        tied: false,
      },
    ]);
    const page: any = await svc.getPage(LeaderboardPeriod.ALL_TIME, 1, 20);
    expect(page.data.map((r: any) => [r.rank, r.position, r.tied])).toEqual([
      [1, 1, false],
      [2, 2, false],
      [3, 3, true],
      [3, 4, true],
      [5, 5, false],
    ]);
    const [sql] = dataSource.query.mock.calls[0];
    expect(sql).toContain('COALESCE(e."competitionRank", e.rank) AS rank');
  });

  it('my rank returns the competition rank and the tie flag', async () => {
    const { svc } = build([{ rank: 3, position: 4, points: 28, tied: true }]);
    await expect(
      svc.getMyRank('d', LeaderboardPeriod.ALL_TIME),
    ).resolves.toEqual({ rank: 3, position: 4, points: 28, tied: true });
  });
});
