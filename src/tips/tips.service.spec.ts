import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { TipsService } from './tips.service';
import { TipStatus } from './entities/tip.entity';
import { User } from '../users/entities/user.entity';

function user(opts: { admin?: boolean; vip?: boolean }): User {
  const u = new User();
  u.id = 'u1';
  u.roles = (opts.admin ? [{ name: 'admin' }] : [{ name: 'user' }]) as any;
  u.isVip = !!opts.vip;
  u.vipExpiresAt = opts.vip ? new Date(Date.now() + 86_400_000) : null;
  return u;
}

function build() {
  const qb: any = {
    select: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    offset: jest.fn().mockReturnThis(),
    clone: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(0),
    getMany: jest.fn().mockResolvedValue([]),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    getOne: jest.fn(),
  };
  const repo: any = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
  // updateStatus locks the row in a transaction: the mock runs it on the same repo
  repo.manager = {
    transaction: jest.fn((fn: (m: unknown) => unknown) =>
      fn({ getRepository: () => repo }),
    ),
  };
  const store = new Map<string, unknown>();
  const cache: any = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const gamification: any = { settleTip: jest.fn().mockResolvedValue({}) };
  const service = new TipsService(repo, {} as any, gamification, cache);
  return { service, qb, repo, cache, gamification };
}

const vipFilter = (qb: any) =>
  qb.andWhere.mock.calls.filter((c: unknown[]) =>
    String(c[0]).includes('tip.isVip'),
  );

describe('TipsService access control', () => {
  describe('findAll', () => {
    it('anonymous users can NOT list VIP tips via ?isVip=true', async () => {
      const { service, qb } = build();
      await service.findAll({ isVip: true, page: 1, limit: 20 }, undefined);
      const calls = vipFilter(qb);
      expect(calls).toHaveLength(1);
      expect(calls[0][1]).toEqual({ vip: false });
    });

    it('free users can NOT list VIP tips via ?isVip=true', async () => {
      const { service, qb } = build();
      await service.findAll({ isVip: true }, user({}));
      expect(vipFilter(qb)[0][1]).toEqual({ vip: false });
    });

    it('VIP users may request the premium tier', async () => {
      const { service, qb } = build();
      await service.findAll({ isVip: true }, user({ vip: true }));
      expect(vipFilter(qb)[0][1]).toEqual({ vip: true });
    });

    it('admins may request the premium tier', async () => {
      const { service, qb } = build();
      await service.findAll({ isVip: true }, user({ admin: true }));
      expect(vipFilter(qb)[0][1]).toEqual({ vip: true });
    });

    it('with no filter, non-entitled users only ever get free tips', async () => {
      const { service, qb } = build();
      await service.findAll({}, undefined);
      const calls = vipFilter(qb);
      expect(calls).toHaveLength(1);
      expect(calls[0][1]).toEqual({ vip: false });
    });

    it('does not mix cached premium results into the free tier cache key', async () => {
      const { service, cache } = build();
      await service.findAll({}, undefined);
      await service.findAll({ isVip: true }, user({ vip: true }));
      const keys = cache.set.mock.calls
        .map((c: unknown[]) => String(c[0]))
        .filter((k: string) => k.startsWith('tips:feed'));
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys.some((k: string) => k.includes(':f:'))).toBe(true);
      expect(keys.some((k: string) => k.includes(':v:'))).toBe(true);
    });
  });

  describe('findById', () => {
    it('hides premium tip details from anonymous callers', async () => {
      const { service, qb } = build();
      qb.getOne.mockResolvedValue({ id: 't', isVip: true });
      await expect(service.findById('t', undefined)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('a locked 403 carries only the public teaser, never the pick, odds or reasoning', async () => {
      const { service, qb } = build();
      const kickoffTime = new Date('2026-12-28T20:00:00Z');
      qb.getOne.mockResolvedValue({
        id: 't',
        isVip: true,
        match: 'Arsenal vs Chelsea',
        league: 'Premier League',
        kickoffTime,
        status: 'pending',
        pick: 'Home win',
        odds: 1.9,
        reasoning: 'secret',
      });
      const err = await service.findById('t', undefined).catch((e) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      const body = err.getResponse();
      expect(body.teaser).toEqual({
        id: 't',
        match: 'Arsenal vs Chelsea',
        league: 'Premier League',
        kickoffTime,
        status: 'pending',
      });
      expect(JSON.stringify(body)).not.toMatch(/Home win|1\.9|secret/);
    });

    it('hides premium tip details from non-VIP users', async () => {
      const { service, qb } = build();
      qb.getOne.mockResolvedValue({ id: 't', isVip: true });
      await expect(service.findById('t', user({}))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('returns premium tips to VIPs, exposing only the creator id', async () => {
      const { service, qb } = build();
      qb.getOne.mockResolvedValue({
        id: 't',
        isVip: true,
        createdById: 'admin-1',
      });
      const tip = await service.findById('t', user({ vip: true }));
      expect(tip.createdBy).toEqual({ id: 'admin-1' });
      expect((tip as any).createdById).toBeUndefined();
    });

    it('returns free tips to anyone', async () => {
      const { service, qb } = build();
      qb.getOne.mockResolvedValue({ id: 't', isVip: false });
      await expect(service.findById('t', undefined)).resolves.toBeDefined();
    });

    it('404s for a missing tip', async () => {
      const { service, qb } = build();
      qb.getOne.mockResolvedValue(null);
      await expect(service.findById('t', undefined)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('getVipTips', () => {
    it('rejects non-entitled callers', async () => {
      const { service } = build();
      await expect(service.getVipTips(user({}), {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('tipster tips (QA round 3)', () => {
    const admin: any = { id: 'admin', isAdmin: () => true };
    it('PATCH /tips/:id refuses a tipster tip: odds and pick change only through the logged tools', async () => {
      const { service, repo } = build();
      repo.findOne = jest.fn().mockResolvedValue({
        id: 't',
        tipsterId: 'p1',
        status: TipStatus.PENDING,
        createdBy: { id: 'u1' },
      });
      repo.save = jest.fn();
      await expect(service.update('t', { odds: 7.5 }, admin)).rejects.toThrow(
        /use the tipster tools/,
      );
      await expect(
        service.update('t', { pick: 'Home win' }, admin),
      ).rejects.toThrow(/use the tipster tools/);
      expect(repo.save).not.toHaveBeenCalled();
    });
    it('a tip voided with a strike cannot be settled again', async () => {
      const { service, repo } = build();
      repo.findOne = jest.fn().mockResolvedValue({
        id: 't',
        tipsterId: 'p1',
        status: TipStatus.VOID,
        kickoffTime: new Date(Date.now() - 86_400_000),
        resultNotes:
          'Voided: posted after kick-off or wrong fixture. Posted at 16:10',
      });
      repo.save = jest.fn();
      await expect(
        service.updateStatus('t', {
          status: TipStatus.WON,
          kickoffConfirmed: true,
        }),
      ).rejects.toThrow(/voided with a strike/);
      expect(repo.save).not.toHaveBeenCalled();
    });
    it('locks the row; a second identical settle gets 409', async () => {
      const { service, repo } = build();
      const row: any = {
        id: 't',
        status: TipStatus.PENDING,
        kickoffTime: new Date(Date.now() - 86_400_000),
        homeScore: null,
        awayScore: null,
      };
      repo.findOne = jest.fn(() => Promise.resolve({ ...row }));
      repo.save = jest.fn((t) => {
        Object.assign(row, t);
        return Promise.resolve(t);
      });
      await service.updateStatus('t', {
        status: TipStatus.WON,
        homeScore: 2,
        awayScore: 1,
      });
      expect(repo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
      );
      await expect(
        service.updateStatus('t', {
          status: TipStatus.WON,
          homeScore: 2,
          awayScore: 1,
        }),
      ).rejects.toThrow(/already settled as won/);
      // a score correction on a settled tip is still allowed
      await service.updateStatus('t', {
        status: TipStatus.WON,
        homeScore: 3,
        awayScore: 1,
      });
      expect(repo.save).toHaveBeenCalledTimes(2);
    });
  });

  describe('updateStatus', () => {
    it('triggers prediction settlement when a tip is resulted, and invalidates the feed cache', async () => {
      const { service, repo, cache, gamification } = build();
      repo.findOne = jest
        .fn()
        .mockResolvedValue({ id: 't', status: TipStatus.PENDING });
      repo.save = jest.fn((t) => Promise.resolve(t));
      await service.updateStatus('t', {
        status: TipStatus.WON,
        homeScore: 2,
        awayScore: 1,
      });
      expect(gamification.settleTip).toHaveBeenCalledWith('t');
      const call = cache.set.mock.calls.find(
        (c: unknown[]) => c[0] === 'tips:version',
      );
      expect(call).toBeDefined();
      expect(call[1]).toBeGreaterThan(0);
      // an explicit long ttl: 0 means "store default" (30 s) in the in-memory store
      expect(call[2]).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000);
    });

    it('never reuses an old cache generation after the version key is lost', async () => {
      let clock = 1_800_000_000_000;
      const now = jest
        .spyOn(Date, 'now')
        .mockImplementation(() => (clock += 5));
      const { service, repo, cache } = build();
      repo.findOne = jest
        .fn()
        .mockResolvedValue({ id: 't', status: TipStatus.PENDING });
      repo.save = jest.fn((t) => Promise.resolve(t));
      const before = await (service as any).version();
      await service.updateStatus('t', {
        status: TipStatus.WON,
        homeScore: 1,
        awayScore: 0,
      });
      const afterWrite = await (service as any).version();
      expect(afterWrite).toBeGreaterThan(before);
      // simulate the key expiring / being evicted: the next generation must be new, not 0 or `before`
      cache.get.mockImplementationOnce(() => Promise.resolve(undefined));
      const afterLoss = await (service as any).version();
      expect(afterLoss).not.toBe(0);
      expect(afterLoss).not.toBe(before);
      now.mockRestore();
    });

    it('does not fail the admin action if settlement throws (the sweep retries)', async () => {
      const { service, repo, gamification } = build();
      repo.findOne = jest
        .fn()
        .mockResolvedValue({ id: 't', status: TipStatus.PENDING });
      repo.save = jest.fn((t) => Promise.resolve(t));
      gamification.settleTip.mockRejectedValue(new Error('db down'));
      await expect(
        service.updateStatus('t', { status: TipStatus.LOST }),
      ).resolves.toBeDefined();
    });

    it('does not settle when set back to pending', async () => {
      const { service, repo, gamification } = build();
      repo.findOne = jest
        .fn()
        .mockResolvedValue({ id: 't', status: TipStatus.WON });
      repo.save = jest.fn((t) => Promise.resolve(t));
      await service.updateStatus('t', { status: TipStatus.PENDING });
      expect(gamification.settleTip).not.toHaveBeenCalled();
    });
  });
});

describe('TipsService: hidden reasoning is labelled for admins (QA4 L2)', () => {
  it('selects reasoningHiddenAt and keeps it on a tipster tip in an admin list', async () => {
    const { service, qb } = build();
    const hiddenAt = new Date('2027-01-05T10:00:00Z');
    qb.getMany.mockResolvedValue([
      {
        id: 't1',
        reasoning: 'call me',
        reasoningHiddenAt: hiddenAt,
        tipsterId: 'p1',
      },
      {
        id: 't2',
        reasoning: 'house text',
        reasoningHiddenAt: null,
        tipsterId: null,
      },
    ]);
    const r: any = await service.findAll(
      { source: 'tipster', page: 1, limit: 20 } as any,
      user({ admin: true }),
    );
    expect(qb.select.mock.calls[0][0]).toContain('tip.reasoningHiddenAt');
    const rows = r.data;
    expect(rows[0].reasoningHiddenAt).toEqual(hiddenAt);
    expect('reasoningHiddenAt' in rows[1]).toBe(false);
  });
});
