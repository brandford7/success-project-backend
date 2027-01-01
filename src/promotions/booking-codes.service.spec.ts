import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { BookingCodesService } from './booking-codes.service';
import { Tip, TipStatus } from '../tips/entities/tip.entity';

const NOW = new Date('2027-03-10T12:00:00Z');
const H = 3_600_000;
const P1 = '11111111-1111-4111-8111-111111111111';
const T1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const T2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function tipRow(id: string, over: Partial<Tip> = {}): Tip {
  return Object.assign(new Tip(), {
    id,
    match: 'A vs B',
    league: 'League',
    pick: 'Home win',
    odds: 1.8,
    kickoffTime: new Date(NOW.getTime() + 4 * H),
    status: TipStatus.PENDING,
    isVip: false,
    withdrawnAt: null,
    publishAt: null,
    ...over,
  });
}

function qb(result: { many?: unknown[]; count?: number } = {}) {
  const b: any = {
    calls: [] as string[],
    where: jest.fn((s: string) => (b.calls.push(s), b)),
    andWhere: jest.fn((s: string) => (b.calls.push(s), b)),
    orderBy: jest.fn(() => b),
    addOrderBy: jest.fn(() => b),
    take: jest.fn(() => b),
    select: jest.fn(() => b),
    leftJoinAndSelect: jest.fn(() => b),
    getMany: jest.fn().mockResolvedValue(result.many ?? []),
    getCount: jest.fn().mockResolvedValue(result.count ?? 0),
  };
  return b;
}

function setup(
  opts: { tips?: Tip[]; dupCount?: number; codes?: unknown[] } = {},
) {
  const codeQb = qb({ many: opts.codes ?? [], count: opts.dupCount ?? 0 });
  const codes: any = {
    createQueryBuilder: jest.fn(() => codeQb),
    create: jest.fn((x) => x),
    save: jest.fn((x) =>
      Promise.resolve({ id: 'new-code', createdAt: NOW, ...x }),
    ),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const partners: any = {
    findOne: jest.fn().mockResolvedValue({
      id: P1,
      name: '1xBet',
      slug: '1xbet',
      promoCode: '1XBSUCCESS',
    }),
    find: jest.fn().mockResolvedValue([]),
  };
  const tipQb = qb({ many: opts.tips ?? [] });
  const tips: any = {
    find: jest.fn().mockResolvedValue(opts.tips ?? [tipRow(T1), tipRow(T2)]),
    createQueryBuilder: jest.fn(() => tipQb),
  };
  const svc = new BookingCodesService(codes, partners, tips);
  return { svc, codes, partners, tips, codeQb };
}

const dto = (over: Record<string, unknown> = {}) =>
  ({
    partnerId: P1,
    code: 'ABC123',
    label: "Today's free tips",
    tipIds: [T1, T2],
    ...over,
  }) as any;

describe('BookingCodesService.create', () => {
  it('defaults validUntil to the earliest kickoff and computes the total odds', async () => {
    const early = new Date(NOW.getTime() + 2 * H);
    const { svc, codes } = setup({
      tips: [tipRow(T1), tipRow(T2, { kickoffTime: early, odds: 2 })],
    });
    const out = await svc.create(dto(), NOW);
    const saved = codes.save.mock.calls[0][0];
    expect(saved.validUntil).toEqual(early);
    expect(saved.totalOdds).toBe(3.6);
    expect(saved.tipIds).toEqual([T2, T1]); // kickoff order
    expect(saved.isVip).toBe(false);
    expect(out.live).toBe(true);
    expect(out.partner.name).toBe('1xBet');
  });

  it('refuses VIP tips in a free slip (the code would reveal them)', async () => {
    const { svc } = setup({ tips: [tipRow(T1), tipRow(T2, { isVip: true })] });
    await expect(svc.create(dto(), NOW)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(svc.create(dto({ isVip: true }), NOW)).resolves.toMatchObject({
      isVip: true,
    });
  });

  it('refuses tips that kicked off, are settled, withdrawn or unknown', async () => {
    const started = setup({
      tips: [
        tipRow(T1),
        tipRow(T2, { kickoffTime: new Date(NOW.getTime() - 1) }),
      ],
    });
    await expect(started.svc.create(dto(), NOW)).rejects.toThrow(/kicked off/);
    const settled = setup({
      tips: [tipRow(T1), tipRow(T2, { status: TipStatus.WON })],
    });
    await expect(settled.svc.create(dto(), NOW)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const withdrawn = setup({
      tips: [tipRow(T1), tipRow(T2, { withdrawnAt: NOW })],
    });
    await expect(withdrawn.svc.create(dto(), NOW)).rejects.toThrow(/withdrawn/);
    const missing = setup({ tips: [tipRow(T1)] });
    await expect(missing.svc.create(dto(), NOW)).rejects.toThrow(
      /does not exist/,
    );
  });

  it('validUntil: must be in the future and not after the last kickoff', async () => {
    const { svc } = setup();
    await expect(
      svc.create(
        dto({ validUntil: new Date(NOW.getTime() - H).toISOString() }),
        NOW,
      ),
    ).rejects.toThrow(/future/);
    await expect(
      svc.create(
        dto({ validUntil: new Date(NOW.getTime() + 9 * H).toISOString() }),
        NOW,
      ),
    ).rejects.toThrow(/last kickoff/);
    await expect(
      svc.create(
        dto({ validUntil: new Date(NOW.getTime() + 4 * H).toISOString() }),
        NOW,
      ),
    ).resolves.toBeTruthy();
  });

  it('refuses a bad code, an unknown partner and a duplicate live code', async () => {
    await expect(
      setup().svc.create(dto({ code: 'a!' }), NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
    const noPartner = setup();
    noPartner.partners.findOne.mockResolvedValue(null);
    await expect(noPartner.svc.create(dto(), NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      setup({ dupCount: 1 }).svc.create(dto(), NOW),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('delete of an unknown id is a 404', async () => {
    const { svc, codes } = setup();
    codes.delete.mockResolvedValue({ affected: 0 });
    await expect(svc.remove(P1)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('BookingCodesService.listSlips', () => {
  it('for a viewer without VIP the query itself excludes VIP codes', async () => {
    const { svc, codeQb } = setup();
    await svc.listSlips({
      placement: 'tip',
      tipId: T1,
      country: 'GH',
      vip: false,
      now: NOW,
    });
    expect(codeQb.calls).toContain('c.isVip = false');
    expect(codeQb.calls).toContain(':tipId = ANY(c.tipIds)');
  });

  it('the VIP placement answers nothing to a viewer without VIP (no query at all)', async () => {
    const { svc, codes } = setup();
    const out = await svc.listSlips({
      placement: 'vip',
      tipId: null,
      country: 'GH',
      vip: false,
      now: NOW,
    });
    expect(out.slips).toEqual([]);
    expect(codes.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('tip placement without a tip id answers nothing', async () => {
    const { svc, codes } = setup();
    const out = await svc.listSlips({
      placement: 'tip',
      tipId: null,
      country: 'GH',
      vip: true,
      now: NOW,
    });
    expect(out.slips).toEqual([]);
    expect(codes.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('only live codes are read, and only published, not withdrawn tips are used', async () => {
    const live = {
      id: 'c1',
      partnerId: P1,
      code: 'ABC123',
      label: 'Free',
      tipIds: [T1],
      totalOdds: 1.8,
      validUntil: new Date(NOW.getTime() + H),
      isVip: false,
      createdAt: NOW,
    };
    const { svc, codeQb, tips, partners } = setup({
      codes: [live],
      tips: [tipRow(T1)],
    });
    partners.find.mockResolvedValue([
      {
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
        promoCode: null,
      },
    ]);
    const out = await svc.listSlips({
      placement: 'home',
      tipId: null,
      country: 'GH',
      vip: false,
      now: NOW,
    });
    expect(codeQb.calls[0]).toBe('c.validUntil > :now');
    const tqb = tips.createQueryBuilder.mock.results[0].value;
    expect(tqb.calls).toEqual(
      expect.arrayContaining([
        't.withdrawnAt IS NULL',
        '(t.publishAt IS NULL OR t.publishAt <= :now)',
      ]),
    );
    expect(out.slips).toHaveLength(1);
    expect(out.slips[0].codes[0].clickUrl).toBe('/api/go/1xbet?p=booking');
  });
});
