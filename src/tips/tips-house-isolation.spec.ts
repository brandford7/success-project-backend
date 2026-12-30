import { NotFoundException } from '@nestjs/common';
import { TipsService } from './tips.service';
import { TipStatus } from './entities/tip.entity';
import { User } from '../users/entities/user.entity';
import { GamificationService } from '../gamification/gamification.service';

/**
 * Tipster tips (tipsterId set) must never reach house lists, facets, teasers,
 * the house record, statistics, tip pages or predictions. Admins can ask for
 * them explicitly (?source=tipster|all, ?needsResult=true).
 */
function user(opts: { admin?: boolean; vip?: boolean } = {}): User {
  const u = new User();
  u.id = 'u1';
  u.roles = (opts.admin ? [{ name: 'admin' }] : [{ name: 'user' }]) as any;
  u.isVip = !!opts.vip;
  u.vipExpiresAt = opts.vip ? new Date(Date.now() + 86_400_000) : null;
  return u;
}

function build() {
  const qbs: any[] = [];
  const makeQb = () => {
    const qb: any = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      offset: jest.fn().mockReturnThis(),
      clone: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(0),
      getMany: jest.fn().mockResolvedValue([]),
      getRawMany: jest.fn().mockResolvedValue([]),
      getOne: jest.fn().mockResolvedValue(null),
    };
    qbs.push(qb);
    return qb;
  };
  const repo: any = { createQueryBuilder: jest.fn(makeQb) };
  const store = new Map<string, unknown>();
  const cache: any = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const service = new TipsService(
    repo,
    {} as any,
    { settleTip: jest.fn() } as any,
    cache,
  );
  return { service, qbs };
}

const wheres = (qb: any): string[] => [
  ...qb.where.mock.calls.map((c: unknown[]) => String(c[0])),
  ...qb.andWhere.mock.calls.map((c: unknown[]) => String(c[0])),
];
const HOUSE = 'tip.tipsterId IS NULL';

describe('house tips stay house-only', () => {
  it.each([
    ['anonymous', undefined],
    ['free user', user()],
    ['VIP', user({ vip: true })],
  ])('feed for %s filters to house tips', async (_n, u) => {
    const { service, qbs } = build();
    await service.findAll({ view: 'upcoming' }, u);
    expect(wheres(qbs[0])).toContain(HOUSE);
  });

  it('non-admins cannot ask for tipster tips with ?source', async () => {
    const { service, qbs } = build();
    await service.findAll(
      { source: 'tipster', needsResult: true } as any,
      user({ vip: true }),
    );
    expect(wheres(qbs[0])).toContain(HOUSE);
    expect(wheres(qbs[0]).join(' ')).not.toContain('IS NOT NULL');
    expect(wheres(qbs[0]).join(' ')).not.toContain('kickoffTime <= now()');
  });

  it('admin lists are house by default', async () => {
    const { service, qbs } = build();
    await service.findAll({}, user({ admin: true }));
    expect(wheres(qbs[0])).toContain(HOUSE);
    expect(qbs[0].leftJoin).not.toHaveBeenCalled();
  });

  it('admins can list tipster tips awaiting results (with the tipster handle)', async () => {
    const { service, qbs } = build();
    await service.findAll(
      { source: 'tipster', needsResult: true },
      user({ admin: true }),
    );
    const w = wheres(qbs[0]);
    expect(w).toContain('tip.tipsterId IS NOT NULL');
    expect(w).toContain(
      'tip.status = :needsStatus AND tip.kickoffTime <= now()',
    );
    expect(w).not.toContain(HOUSE);
    expect(qbs[0].leftJoin).toHaveBeenCalledWith('tip.tipster', 'tp');
  });

  it('admin source=all has no house filter', async () => {
    const { service, qbs } = build();
    await service.findAll({ source: 'all' }, user({ admin: true }));
    expect(wheres(qbs[0])).not.toContain(HOUSE);
  });

  it('facets (league, day and market counts) count house tips only', async () => {
    const { service, qbs } = build();
    await service.getFacets({}, undefined);
    expect(qbs).toHaveLength(3);
    for (const qb of qbs) expect(wheres(qb)).toContain(HOUSE);
  });

  it('teasers, the record and statistics are house-only', async () => {
    const { service, qbs } = build();
    await service.getTeasers({});
    await service.getRecord('free', 10);
    await service.getStatistics();
    expect(qbs.length).toBeGreaterThanOrEqual(4);
    for (const qb of qbs) expect(wheres(qb)).toContain(HOUSE);
  });

  it('a tipster tip has no house tip page for non-admins, even from cache', async () => {
    const tip = {
      id: 't1',
      tipsterId: 'p1',
      isVip: false,
      publishAt: null,
      status: TipStatus.PENDING,
      match: 'A vs B',
    };
    const first = build();
    first.service['baseQuery'] = () =>
      ({ andWhere: () => ({ getOne: async () => ({ ...tip }) }) }) as any;
    await expect(
      first.service.findById('t1', user({ vip: true })),
    ).rejects.toBeInstanceOf(NotFoundException);
    // admins can open it; the cached copy keeps tipsterId for the next reader
    const admin = await first.service.findById('t1', user({ admin: true }));
    expect(admin).not.toHaveProperty('tipsterId');
    await expect(
      first.service.findById('t1', undefined),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('predictions are for house tips only', () => {
  it('predicting on a tipster tip is a 404', async () => {
    const tips: any = {
      findOne: jest.fn().mockResolvedValue({
        id: 't1',
        tipsterId: 'p1',
        isVip: false,
        publishAt: null,
        status: TipStatus.PENDING,
        kickoffTime: new Date(Date.now() + 3_600_000),
      }),
    };
    const svc = new GamificationService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      tips,
      {} as any,
      {} as any,
    );
    await expect(
      svc.submitPrediction(user(), {
        tipId: 't1',
        predictedOutcome: 'home',
      } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tips.findOne.mock.calls[0][0].select).toContain('tipsterId');
  });
});
