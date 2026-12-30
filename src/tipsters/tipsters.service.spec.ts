import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { TipstersService } from './tipsters.service';
import {
  TipsterProfile,
  TipsterStatus,
} from './entities/tipster-profile.entity';
import { Tip, TipStatus } from '../tips/entities/tip.entity';
import { User } from '../users/entities/user.entity';

const PID = '22222222-2222-4222-8222-222222222222';
const TID = '33333333-3333-4333-8333-333333333333';
const inMin = (m: number) => new Date(Date.now() + m * 60_000);

function user(over: Partial<User> = {}, roles: string[] = ['user']): User {
  return Object.assign(new User(), {
    id: 'u1',
    email: 'kofi@example.com',
    emailVerifiedAt: new Date('2027-01-01'),
    roles: roles.map((name) => ({ name })),
    ...over,
  });
}

function profile(over: Partial<TipsterProfile> = {}): TipsterProfile {
  return Object.assign(new TipsterProfile(), {
    id: PID,
    userId: 'u1',
    handle: 'kofi_tips',
    displayName: 'Kofi',
    bio: 'Premier League and Ghana football.',
    leagues: ['Premier League'],
    status: TipsterStatus.ACTIVE,
    appliedAt: new Date('2027-01-02'),
    reviewedAt: new Date('2027-01-03'),
    reviewedById: 'admin1',
    approvedAt: new Date('2027-01-03'),
    rejectionReason: null,
    suspendedReason: null,
    paidApprovedAt: null,
    createdAt: new Date('2027-01-02'),
    updatedAt: new Date('2027-01-03'),
    ...over,
  });
}

function tipRow(over: Partial<Tip> = {}): Tip {
  return Object.assign(new Tip(), {
    id: TID,
    match: 'Arsenal vs Chelsea',
    league: 'Premier League',
    category: 'Full Time',
    pick: 'Home win',
    odds: '1.85',
    reasoning: null,
    kickoffTime: inMin(120),
    status: TipStatus.PENDING,
    homeScore: null,
    awayScore: null,
    resultNotes: null,
    isVip: false,
    tipsterId: PID,
    ...over,
  });
}

const validTip = () => ({
  match: 'Arsenal vs Chelsea',
  league: 'Premier League',
  kickoffTime: inMin(120).toISOString(),
  category: 'Full Time',
  pick: 'Home win',
  odds: 1.85,
  reasoning: 'Strong home form.',
});

function setup(
  opts: {
    profile?: TipsterProfile | null;
    postedToday?: number;
    duplicate?: boolean;
    ownTip?: Tip | null;
  } = {},
) {
  const store = new Map<string, unknown>();
  const cache: any = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const profiles: any = {
    findOne: jest
      .fn()
      .mockResolvedValue(opts.profile === undefined ? profile() : opts.profile),
    save: jest.fn(async (x) => ({ ...x, id: x.id ?? PID })),
    create: jest.fn((x) => Object.assign(new TipsterProfile(), x)),
  };
  const qb: any = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  const tips: any = {
    find: jest.fn().mockResolvedValue([]),
    createQueryBuilder: jest.fn(() => qb),
  };
  const tipRepoInTx: any = {
    create: jest.fn((x) => Object.assign(new Tip(), x)),
    save: jest.fn(async (x) => Object.assign(new Tip(), { id: TID, ...x })),
    findOne: jest
      .fn()
      .mockResolvedValue(opts.ownTip === undefined ? tipRow() : opts.ownTip),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const profileRepoInTx: any = {
    findOne: jest
      .fn()
      .mockResolvedValue(opts.profile === undefined ? profile() : opts.profile),
    save: jest.fn(async (x) => x),
  };
  const manager: any = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('count(*)::int AS n'))
        return [{ n: opts.postedToday ?? 0 }];
      if (sql.includes('SELECT 1 FROM tips'))
        return opts.duplicate ? [{ '?column?': 1 }] : [];
      return [];
    }),
    getRepository: jest.fn((e: unknown) =>
      e === Tip ? tipRepoInTx : profileRepoInTx,
    ),
  };
  const dataSource: any = {
    query: jest.fn().mockResolvedValue([]),
    manager,
    transaction: jest.fn((cb: (m: unknown) => unknown) => cb(manager)),
  };
  const tipsService: any = { cacheVersion: jest.fn().mockResolvedValue(7) };
  const svc = new TipstersService(
    profiles,
    tips,
    dataSource,
    tipsService,
    cache,
  );
  return {
    svc,
    profiles,
    tips,
    qb,
    tipRepoInTx,
    profileRepoInTx,
    manager,
    dataSource,
    cache,
    store,
  };
}

describe('TipstersService: applying', () => {
  const dto = {
    handle: 'kofi_tips',
    displayName: 'Kofi',
    bio: 'I study the Ghana Premier League.',
    leagues: ['Ghana Premier League'],
  };

  it('needs a verified email', async () => {
    const { svc } = setup({ profile: null });
    await expect(
      svc.apply(user({ emailVerifiedAt: null }), dto),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.apply(user({ email: null }), dto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('creates a pending profile', async () => {
    const { svc, profiles } = setup({ profile: null });
    const r = await svc.apply(user(), dto);
    expect(r.profile.status).toBe(TipsterStatus.PENDING);
    expect(profiles.save.mock.calls[0][0]).toMatchObject({
      userId: 'u1',
      handle: 'kofi_tips',
      status: 'pending',
    });
    expect(r.profile).not.toHaveProperty('userId');
  });

  it('rejects banned wording in the bio or display name', async () => {
    const { svc } = setup({ profile: null });
    await expect(
      svc.apply(user(), { ...dto, bio: 'Sure win every weekend' }),
    ).rejects.toThrow(/sure win/);
    await expect(
      svc.apply(user(), { ...dto, displayName: 'Guaranteed Kofi' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks reserved handles', async () => {
    const { svc } = setup({ profile: null });
    await expect(
      svc.apply(user(), { ...dto, handle: 'admin' }),
    ).rejects.toThrow(/reserved/);
  });

  it('a pending or active applicant cannot apply again', async () => {
    const { svc } = setup({
      profile: profile({ status: TipsterStatus.PENDING }),
    });
    await expect(svc.apply(user(), dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const s2 = setup();
    await expect(s2.svc.apply(user(), dto)).rejects.toThrow(
      /already a tipster/,
    );
  });

  it('a rejected applicant can apply again (reason cleared)', async () => {
    const { svc, profiles } = setup({
      profile: profile({
        status: TipsterStatus.REJECTED,
        rejectionReason: 'Too short',
      }),
    });
    const r = await svc.apply(user(), dto);
    expect(r.profile.status).toBe('pending');
    expect(profiles.save.mock.calls[0][0].rejectionReason).toBeNull();
  });

  it('a taken handle is a clear 409', async () => {
    const { svc, profiles } = setup({ profile: null });
    profiles.save.mockRejectedValueOnce({
      code: '23505',
      constraint: 'UQ_tipster_profiles_handle',
    });
    await expect(svc.apply(user(), dto)).rejects.toThrow(/handle is taken/);
  });
});

describe('TipstersService: own profile', () => {
  it('no profile yet: profile null', async () => {
    const { svc } = setup({ profile: null });
    expect((await svc.getMine(user())).profile).toBeNull();
  });

  it('the handle cannot change after approval', async () => {
    const { svc } = setup();
    await expect(
      svc.updateMine(user(), { handle: 'new_name' }),
    ).rejects.toThrow(/cannot change/);
  });

  it('the handle can change while pending', async () => {
    const { svc } = setup({
      profile: profile({ status: TipsterStatus.PENDING, approvedAt: null }),
    });
    const r = await svc.updateMine(user(), { handle: 'new_name' });
    expect(r.profile.handle).toBe('new_name');
  });

  it('suspended tipsters cannot edit', async () => {
    const { svc } = setup({
      profile: profile({ status: TipsterStatus.SUSPENDED }),
    });
    await expect(svc.updateMine(user(), { bio: 'x' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('TipstersService: posting tips', () => {
  const tipster = user({}, ['user', 'tipster']);

  it.each([
    [null, /Apply/],
    [profile({ status: TipsterStatus.PENDING }), /waiting/],
    [profile({ status: TipsterStatus.REJECTED }), /not approved/],
    [profile({ status: TipsterStatus.SUSPENDED }), /suspended/],
  ])('re-checks the status, not just the role (%#)', async (p, msg) => {
    const { svc, dataSource } = setup({ profile: p });
    await expect(svc.postTip(tipster, validTip())).rejects.toThrow(msg);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('saves a free tip owned by the tipster', async () => {
    const { svc, tipRepoInTx, store } = setup();
    const r = await svc.postTip(tipster, {
      ...validTip(),
      pick: '1',
      category: '1X2',
    });
    const saved = tipRepoInTx.create.mock.calls[0][0];
    expect(saved).toMatchObject({
      tipsterId: PID,
      isVip: false,
      publishAt: null,
      pick: 'Home win',
      category: 'Full Time',
    });
    expect(r.isVip).toBe(false);
    expect(r.locked).toBe(false);
    expect(new Date(r.locksAt).getTime()).toBe(
      new Date(saved.kickoffTime).getTime() - 5 * 60_000,
    );
    expect(store.get('tipsters:version')).toBe(1);
  });

  it('isVip in the body can never make a VIP tip', async () => {
    const { svc, tipRepoInTx } = setup();
    await svc.postTip(tipster, { ...validTip(), isVip: true } as any);
    expect(tipRepoInTx.create.mock.calls[0][0].isVip).toBe(false);
  });

  it('kickoff must be 5+ minutes away and within 14 days', async () => {
    const { svc } = setup();
    await expect(
      svc.postTip(tipster, {
        ...validTip(),
        kickoffTime: inMin(4).toISOString(),
      }),
    ).rejects.toThrow(/5 minutes/);
    await expect(
      svc.postTip(tipster, {
        ...validTip(),
        kickoffTime: inMin(15 * 24 * 60).toISOString(),
      }),
    ).rejects.toThrow(/14 days/);
  });

  it('banned wording in the reasoning is a 400', async () => {
    const { svc } = setup();
    await expect(
      svc.postTip(tipster, { ...validTip(), reasoning: '100% safe banker' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('odds outside 1.10-20.00 and other markets are refused', async () => {
    const { svc } = setup();
    await expect(
      svc.postTip(tipster, { ...validTip(), odds: 1.05 }),
    ).rejects.toThrow(/between/);
    await expect(
      svc.postTip(tipster, {
        ...validTip(),
        category: 'Correct Score',
        pick: '2-1',
      }),
    ).rejects.toThrow(/Tipsters can post/);
  });

  it('the 11th tip of the UTC day is refused (under an advisory lock)', async () => {
    const { svc, manager } = setup({ postedToday: 10 });
    await expect(svc.postTip(tipster, validTip())).rejects.toThrow(
      /Daily limit/,
    );
    expect(manager.query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
  });

  it('a duplicate (same match and pick) is a 409', async () => {
    const { svc } = setup({ duplicate: true });
    await expect(svc.postTip(tipster, validTip())).rejects.toThrow(
      /already posted/,
    );
  });

  it('a duplicate caught by the unique index is also a 409', async () => {
    const { svc, tipRepoInTx } = setup();
    tipRepoInTx.save.mockRejectedValueOnce({
      code: '23505',
      constraint: 'UQ_tips_tipster_dup',
    });
    await expect(svc.postTip(tipster, validTip())).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('TipstersService: lock window on edit and delete', () => {
  const tipster = user({}, ['user', 'tipster']);

  it('edits a pending tip more than 5 minutes before kickoff', async () => {
    const { svc, tipRepoInTx } = setup();
    const r = await svc.updateTip(tipster, TID, { ...validTip(), odds: 2.1 });
    expect(r.odds).toBe(2.1);
    expect(tipRepoInTx.findOne.mock.calls[0][0]).toMatchObject({
      where: { id: TID, tipsterId: PID },
      lock: { mode: 'pessimistic_write' },
    });
  });

  it('locked from 5 minutes before kickoff, forever', async () => {
    for (const kickoff of [inMin(4), inMin(-60)]) {
      const { svc } = setup({ ownTip: tipRow({ kickoffTime: kickoff }) });
      await expect(svc.updateTip(tipster, TID, validTip())).rejects.toThrow(
        /locked/,
      );
      await expect(svc.deleteTip(tipster, TID)).rejects.toThrow(/locked/);
    }
  });

  it('a locked tip says locked even when the resent kickoff is too soon', async () => {
    const kickoff = inMin(3);
    const { svc } = setup({ ownTip: tipRow({ kickoffTime: kickoff }) });
    await expect(
      svc.updateTip(tipster, TID, {
        ...validTip(),
        kickoffTime: kickoff.toISOString(),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a settled tip is locked even before kickoff (e.g. void)', async () => {
    const { svc } = setup({ ownTip: tipRow({ status: TipStatus.VOID }) });
    await expect(svc.deleteTip(tipster, TID)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it("another tipster's tip is not found", async () => {
    const { svc } = setup({ ownTip: null });
    await expect(svc.deleteTip(tipster, TID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('deletes an open tip', async () => {
    const { svc, tipRepoInTx } = setup();
    await svc.deleteTip(tipster, TID);
    expect(tipRepoInTx.delete).toHaveBeenCalledWith({ id: TID });
  });
});

describe('TipstersService: public pages', () => {
  it('only active tipsters have a profile page', async () => {
    const { svc, profiles } = setup({ profile: null });
    await expect(svc.getPublic('kofi_tips')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(profiles.findOne.mock.calls[0][0].where).toEqual({
      handle: 'kofi_tips',
      status: TipsterStatus.ACTIVE,
    });
  });

  it('the profile never carries user id, email or reviewer', async () => {
    const { svc, tips } = setup();
    tips.find.mockResolvedValue([
      tipRow({ status: TipStatus.WON, odds: '2.00' as any }),
    ]);
    const r: any = await svc.getPublic('KOFI_TIPS');
    const json = JSON.stringify(r);
    expect(json).not.toContain('u1');
    expect(json).not.toContain('admin1');
    expect(json).not.toContain('@');
    expect(r.tipster).toEqual({
      handle: 'kofi_tips',
      displayName: 'Kofi',
      bio: expect.any(String),
      leagues: ['Premier League'],
      memberSince: expect.any(Date),
    });
  });

  it('list: ranked rows get a rank, "New" rows do not; results are cached', async () => {
    const { svc, dataSource } = setup();
    const row = (handle: string, won: number, lost: number) => ({
      id: handle,
      handle,
      displayName: handle,
      leagues: [],
      approvedAt: null,
      total: won + lost,
      pending: 0,
      won,
      lost,
      void: 0,
      profit: won - lost,
      oddsSum: 2 * (won + lost),
    });
    dataSource.query.mockImplementation(async (sql: string) => {
      if (sql.includes('WITH agg'))
        return [row('ranked', 8, 4), row('newbie', 2, 0)];
      if (sql.includes('LEFT JOIN LATERAL')) return [{ total: 2, ranked: 1 }];
      if (sql.includes('row_number()'))
        return [
          { tipsterId: 'ranked', status: 'won' },
          { tipsterId: 'ranked', status: 'lost' },
        ];
      return [];
    });
    const r = await svc.listPublic('profit', 1, 20);
    expect(r.data.map((d) => [d.handle, d.rank, d.stats.isNew])).toEqual([
      ['ranked', 1, false],
      ['newbie', null, true],
    ]);
    expect(r.data[0].stats.form).toEqual(['W', 'L']);
    expect(JSON.stringify(r)).not.toMatch(/userId|email/);
    const calls = dataSource.query.mock.calls.length;
    await svc.listPublic('profit', 1, 20);
    expect(dataSource.query.mock.calls.length).toBe(calls);
    // the aggregate only reads active tipsters
    expect(dataSource.query.mock.calls[0][0]).toContain(
      `WHERE tp.status = 'active'`,
    );
  });
});

describe('TipstersService: admin review', () => {
  const admin = user({ id: 'admin1' }, ['admin']);
  const roleSql = (m: any) =>
    m.query.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((s: string) => s.includes('user_roles'));

  it('approve: pending -> active, sets reviewer and grants the role', async () => {
    const { svc, manager, profileRepoInTx } = setup({
      profile: profile({ status: TipsterStatus.PENDING, approvedAt: null }),
    });
    const r = await svc.approve(admin, PID);
    expect(r.profile.status).toBe('active');
    const saved = profileRepoInTx.save.mock.calls[0][0];
    expect(saved.reviewedById).toBe('admin1');
    expect(saved.approvedAt).toBeInstanceOf(Date);
    expect(roleSql(manager)[0]).toContain('INSERT INTO user_roles');
  });

  it('reject needs a pending application', async () => {
    const { svc } = setup();
    await expect(
      svc.reject(admin, PID, 'Not enough detail'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reject keeps the reason for the applicant', async () => {
    const { svc, profileRepoInTx } = setup({
      profile: profile({ status: TipsterStatus.PENDING }),
    });
    await svc.reject(admin, PID, '  Bio promises results  ');
    expect(profileRepoInTx.save.mock.calls[0][0]).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Bio promises results',
    });
  });

  it('suspend removes the role; reinstate grants it back', async () => {
    const s = setup();
    await s.svc.suspend(admin, PID, 'Posting after kickoff');
    expect(roleSql(s.manager)[0]).toContain('DELETE FROM user_roles');
    const r = setup({
      profile: profile({
        status: TipsterStatus.SUSPENDED,
        suspendedReason: 'x',
      }),
    });
    const out = await r.svc.reinstate(admin, PID);
    expect(out.profile.status).toBe('active');
    expect(out.profile.suspendedReason).toBeNull();
    expect(roleSql(r.manager)[0]).toContain('INSERT INTO user_roles');
  });

  it('an unknown tipster is a 404', async () => {
    const { svc } = setup({ profile: null });
    await expect(svc.approve(admin, PID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
