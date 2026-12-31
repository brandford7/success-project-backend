import { BadRequestException, ConflictException } from '@nestjs/common';
import { AdminTipsService } from './admin-tips.service';
import { TipsService } from '../tips/tips.service';
import { User } from '../users/entities/user.entity';

const admin = Object.assign(new User(), {
  id: 'a1',
  roles: [{ name: 'admin' }],
});

function build(
  over: { claimed?: boolean; prior?: unknown; tip?: unknown } = {},
) {
  const tipsRepo: any = {
    findOne: jest.fn().mockResolvedValue(over.tip ?? null),
    save: jest.fn((t) => Promise.resolve(t)),
  };
  const bulk: any = {
    findOne: jest.fn().mockResolvedValue(over.prior ?? null),
    update: jest.fn().mockResolvedValue({}),
    delete: jest.fn().mockResolvedValue({}),
  };
  const ds: any = {
    query: jest
      .fn()
      .mockResolvedValue(over.claimed === false ? [] : [{ key: 'k' }]),
    transaction: jest.fn(),
  };
  const tips: any = { invalidateCache: jest.fn() };
  const svc = new AdminTipsService(tipsRepo, bulk, ds, tips, {} as any);
  return { svc, tipsRepo, bulk, ds, tips };
}

describe('AdminTipsService: idempotency and schedule rules', () => {
  it('a replayed key returns the stored result without creating anything', async () => {
    const stored = {
      idempotencyKey: 'k',
      created: 2,
      replayed: false,
      results: [],
    };
    const { svc, ds } = build({
      claimed: false,
      prior: { actorId: 'a1', result: stored },
    });
    await expect(
      svc.bulkCreate(admin, 'k-123456', [{}], false),
    ).resolves.toEqual({ ...stored, replayed: true });
    expect(ds.transaction).not.toHaveBeenCalled();
  });

  it('a concurrent double submit (first still running) gets 409', async () => {
    const { svc } = build({
      claimed: false,
      prior: { actorId: 'a1', result: null },
    });
    await expect(
      svc.bulkCreate(admin, 'k-123456', [{}], false),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("another admin's key cannot be replayed", async () => {
    const { svc } = build({
      claimed: false,
      prior: { actorId: 'other', result: {} },
    });
    await expect(
      svc.bulkCreate(admin, 'k-123456', [{}], false),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('all-or-nothing: one invalid row means nothing is written', async () => {
    const { svc, ds } = build();
    const res = await svc.bulkCreate(
      admin,
      'k-123456',
      [{ match: 'A vs B' }],
      false,
    );
    expect(res.created).toBe(0);
    expect(res.results[0].ok).toBe(false);
    expect(ds.transaction).not.toHaveBeenCalled();
  });

  it('schedule: must be future, before kickoff, pending; null publishes now and invalidates caches', async () => {
    const kickoff = new Date(Date.now() + 48 * 3600_000);
    const mk = () => ({
      id: 't',
      kickoffTime: kickoff,
      status: 'pending',
      publishAt: null,
    });
    let b = build({ tip: mk() });
    await expect(
      b.svc.schedule('t', new Date(Date.now() - 1000).toISOString()),
    ).rejects.toBeInstanceOf(BadRequestException);
    b = build({ tip: mk() });
    await expect(
      b.svc.schedule('t', new Date(kickoff.getTime() + 1000).toISOString()),
    ).rejects.toBeInstanceOf(BadRequestException);
    b = build({ tip: mk() });
    const ok = await b.svc.schedule(
      't',
      new Date(Date.now() + 3600_000).toISOString(),
    );
    expect(ok.scheduled).toBe(true);
    b = build({ tip: { ...mk(), publishAt: new Date(Date.now() + 3600_000) } });
    const now = await b.svc.schedule('t', null);
    expect(now).toMatchObject({ publishAt: null, scheduled: false });
    expect(b.tips.invalidateCache).toHaveBeenCalled();
  });

  it('public reads exclude scheduled tips via one shared SQL rule', () => {
    expect(TipsService.PUBLISHED_SQL).toBe(
      '(tip.publishAt IS NULL OR tip.publishAt <= now())',
    );
  });
});

describe('AdminTipsService: QA round rules', () => {
  it('replay with the same key but different content is refused (409)', async () => {
    const svcFor = (requestHash: string) => {
      const bulk: any = {
        findOne: jest.fn().mockResolvedValue({
          actorId: 'a1',
          result: {
            idempotencyKey: 'k',
            created: 1,
            replayed: false,
            results: [],
            requestHash,
          },
        }),
      };
      const ds: any = { query: jest.fn().mockResolvedValue([]) };
      return new AdminTipsService({} as any, bulk, ds, {} as any, {} as any);
    };
    await expect(
      svcFor('different-hash').bulkCreate(admin, 'k-123456', [{ a: 1 }], false),
    ).rejects.toThrow('already used for different tips');
  });

  it('settle-bulk refuses won/lost before kickoff, allows void', async () => {
    const future = new Date(Date.now() + 3600_000);
    const tip = {
      id: '7d444840-9dc0-41d4-8a8d-5cb1b1b1b1b1',
      pick: 'Home win',
      category: 'Full Time',
      kickoffTime: future,
    };
    const m: any = {
      query: jest
        .fn()
        .mockResolvedValueOnce([{ status: 'pending', kickoffTime: future }]),
    };
    const ds: any = { transaction: jest.fn((cb: any) => cb(m)) };
    const tipsRepo: any = { findByIds: jest.fn().mockResolvedValue([tip]) };
    const svc = new AdminTipsService(
      tipsRepo,
      {} as any,
      ds,
      { invalidateCache: jest.fn() } as any,
      { settleTip: jest.fn() } as any,
    );
    const res = await svc.settleBulk(
      [{ tipId: tip.id, homeScore: 1, awayScore: 0, status: 'won' }],
      false,
    );
    expect(res.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining('only "void"'),
    });
  });

  it('settle-bulk: a tipster tip needs the kickoff confirmation for won/lost; withdrawn tips are refused', async () => {
    const past = new Date(Date.now() - 3 * 3600_000);
    const tip = {
      id: '7d444840-9dc0-41d4-8a8d-5cb1b1b1b1b2',
      pick: 'Home win',
      category: 'Full Time',
      kickoffTime: past,
    };
    const run = async (
      lockedRow: Record<string, unknown>,
      row: Record<string, unknown>,
    ) => {
      const m: any = {
        query: jest
          .fn()
          .mockResolvedValueOnce([lockedRow])
          .mockResolvedValue([]),
      };
      const svc = new AdminTipsService(
        { findByIds: jest.fn().mockResolvedValue([tip]) } as any,
        {} as any,
        { transaction: jest.fn((cb: any) => cb(m)) } as any,
        { invalidateCache: jest.fn().mockResolvedValue(undefined) } as any,
        { settleTip: jest.fn().mockResolvedValue(undefined) } as any,
      );
      const res = await svc.settleBulk(
        [{ tipId: tip.id, homeScore: 1, awayScore: 0, status: 'won', ...row }],
        false,
      );
      return res.results[0];
    };
    const pendingTipster = {
      status: 'pending',
      kickoffTime: past,
      tipsterId: 'p1',
      withdrawnAt: null,
    };
    expect(await run(pendingTipster, {})).toMatchObject({
      ok: false,
      error: expect.stringContaining('Confirm the real kickoff'),
    });
    expect(await run(pendingTipster, { kickoffConfirmed: true })).toMatchObject(
      { ok: true },
    );
    expect(await run(pendingTipster, { status: 'void' })).toMatchObject({
      ok: true,
    });
    expect(
      await run({ ...pendingTipster, withdrawnAt: new Date() }, {}),
    ).toMatchObject({ ok: false, error: expect.stringContaining('withdrew') });
    // house tips are not affected
    expect(await run({ ...pendingTipster, tipsterId: null }, {})).toMatchObject(
      { ok: true },
    );
  });

  it('a public tip with predictions cannot be hidden by scheduling', async () => {
    const tip = {
      id: 't',
      kickoffTime: new Date(Date.now() + 48 * 3600_000),
      status: 'pending',
      publishAt: null,
    };
    const ds: any = { query: jest.fn().mockResolvedValue([{ n: 3 }]) };
    const svc = new AdminTipsService(
      { findOne: jest.fn().mockResolvedValue(tip) } as any,
      {} as any,
      ds,
      {} as any,
      {} as any,
    );
    await expect(
      svc.schedule('t', new Date(Date.now() + 3600_000).toISOString()),
    ).rejects.toThrow('cannot be hidden again');
  });
});
