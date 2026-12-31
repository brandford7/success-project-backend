import { BadRequestException } from '@nestjs/common';
import {
  TipsService,
  assertSettleAllowed,
  assertTipsterSettle,
} from './tips.service';
import { TipStatus } from './entities/tip.entity';
import { User } from '../users/entities/user.entity';

const admin = Object.assign(new User(), {
  id: 'a',
  roles: [{ name: 'admin' }],
});
const HOUR = 3600_000;

function build(existing?: Record<string, unknown>) {
  const repo: any = {
    create: jest.fn((x) => x),
    save: jest.fn((x) => Promise.resolve({ id: 't1', ...x })),
    findOne: jest.fn().mockResolvedValue(existing ? { ...existing } : null),
    query: jest.fn().mockResolvedValue([]),
  };
  const cache: any = { get: jest.fn(), set: jest.fn() };
  const svc = new TipsService(
    repo,
    { incrementUsage: jest.fn().mockResolvedValue(undefined) } as any,
    { settleTip: jest.fn().mockResolvedValue({}) } as any,
    cache,
  );
  return { svc, repo };
}

const base = {
  match: 'Arsenal vs Chelsea',
  league: 'Premier League',
  pick: '1',
  category: '1X2',
  odds: 1.8,
};

describe('single create/update rules', () => {
  it('H7: a new tip with a past kickoff is rejected with a clear message', async () => {
    const { svc } = build();
    await expect(
      svc.create(
        {
          ...base,
          kickoffTime: new Date(Date.now() - HOUR).toISOString(),
        },
        admin,
      ),
    ).rejects.toThrow('Kickoff is in the past');
  });

  it('H5: create stores the canonical pick label and market', async () => {
    const { svc, repo } = build();
    await svc.create(
      {
        ...base,
        kickoffTime: new Date(Date.now() + HOUR).toISOString(),
      },
      admin,
    );
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ pick: 'Home win', category: 'Full Time' }),
    );
  });

  it('editing other fields of an already-started tip is allowed; moving kickoff into the past is not', async () => {
    const started = {
      id: 't1',
      ...base,
      kickoffTime: new Date(Date.now() - HOUR),
      status: TipStatus.PENDING,
      createdBy: admin,
    };
    let b = build(started);
    await expect(
      b.svc.update('t1', { reasoning: 'updated' }, admin),
    ).resolves.toBeDefined();
    b = build(started);
    await expect(
      b.svc.update(
        't1',
        { kickoffTime: new Date(Date.now() - 2 * HOUR).toISOString() },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('M6: won/lost need the match to have kicked off; void is allowed any time', () => {
    const future = new Date(Date.now() + HOUR);
    expect(() =>
      assertSettleAllowed(TipStatus.WON, TipStatus.PENDING, future),
    ).toThrow('only "void"');
    expect(() =>
      assertSettleAllowed(TipStatus.VOID, TipStatus.PENDING, future),
    ).not.toThrow();
    expect(() =>
      assertSettleAllowed(
        TipStatus.LOST,
        TipStatus.PENDING,
        new Date(Date.now() - HOUR),
      ),
    ).not.toThrow();
  });
});

describe('assertTipsterSettle (tipster tips)', () => {
  const base = {
    tipsterId: 'p1',
    withdrawnAt: null,
    status: TipStatus.PENDING,
  };
  it('house tips are not affected', () => {
    expect(() =>
      assertTipsterSettle({ ...base, tipsterId: null }, TipStatus.WON, false),
    ).not.toThrow();
  });
  it('won or lost needs the kickoff confirmation; void does not', () => {
    expect(() => assertTipsterSettle(base, TipStatus.WON, false)).toThrow(
      /Confirm the real kickoff/,
    );
    expect(() => assertTipsterSettle(base, TipStatus.LOST, false)).toThrow();
    expect(() => assertTipsterSettle(base, TipStatus.WON, true)).not.toThrow();
    expect(() =>
      assertTipsterSettle(base, TipStatus.VOID, false),
    ).not.toThrow();
  });
  it('a withdrawn tip is never settled', () => {
    expect(() =>
      assertTipsterSettle(
        { ...base, withdrawnAt: new Date() },
        TipStatus.VOID,
        true,
      ),
    ).toThrow(/withdrew/);
  });
});
