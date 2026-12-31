import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { TipstersService, sameKickoffGroups } from './tipsters.service';
import {
  TipsterProfile,
  TipsterStatus,
} from './entities/tipster-profile.entity';
import { Tip, TipStatus } from '../tips/entities/tip.entity';
import { TipsterTipEdit } from './entities/tipster-tip-edit.entity';
import { TipsterProfileEdit } from './entities/tipster-profile-edit.entity';
import { User } from '../users/entities/user.entity';

const PID = '22222222-2222-4222-8222-222222222222';
const TID = '33333333-3333-4333-8333-333333333333';
/** m minutes from now, rounded down to a 5-minute mark (kickoffs must sit on one) */
const inMin = (m: number) =>
  new Date(Math.floor((Date.now() + m * 60_000) / 300_000) * 300_000);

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
    createdAt: new Date(Date.now() - 3_600_000),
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
    /** the tipster's tips within 36 hours (same-team check) */
    nearby?: Array<{ match: string }>;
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
    count: jest.fn().mockResolvedValue(0),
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
  const tipEditRepo: any = {
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ ...x, editedAt: new Date() })),
  };
  const profileEditRepo: any = {
    insert: jest.fn().mockResolvedValue({}),
    find: jest.fn().mockResolvedValue([]),
  };
  const manager: any = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM tipster_daily_posts'))
        return [{ n: opts.postedToday ?? 0 }];
      if (sql.includes('SELECT 1 FROM tips'))
        return opts.duplicate ? [{ '?column?': 1 }] : [];
      if (sql.includes('SELECT match FROM tips')) return opts.nearby ?? [];
      if (sql.includes('FROM tipster_tip_edits'))
        return tipEditRepo.save.mock.calls.map((c: any[]) => ({
          tipId: c[0].tipId,
          actor: c[0].actor,
          changes: c[0].changes,
          editedAt: new Date(),
        }));
      return [];
    }),
    getRepository: jest.fn((e: unknown) =>
      e === Tip
        ? tipRepoInTx
        : e === TipsterTipEdit
          ? tipEditRepo
          : e === TipsterProfileEdit
            ? profileEditRepo
            : profileRepoInTx,
    ),
  };
  const dataSource: any = {
    query: jest.fn().mockResolvedValue([]),
    manager,
    transaction: jest.fn((cb: (m: unknown) => unknown) => cb(manager)),
    getRepository: jest.fn(() => profileEditRepo),
  };
  const tipsService: any = {
    cacheVersion: jest.fn().mockResolvedValue(7),
    invalidateCache: jest.fn().mockResolvedValue(undefined),
    updateStatus: jest.fn().mockResolvedValue({}),
  };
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
    tipsService,
    tipEditRepo,
    profileEditRepo,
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
    // a generation (timestamp-based), never a small counter
    expect(store.get('tipsters:version')).toBeGreaterThan(1e15);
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

  it('a second tip on the same match (any market) is a 409 (H1a)', async () => {
    const { svc, manager } = setup({ duplicate: true });
    await expect(
      svc.postTip(tipster, {
        ...validTip(),
        match: 'Chelsea FC v Arsenal',
        category: 'BTTS',
        pick: 'Both teams to score: Yes',
      }),
    ).rejects.toThrow(/one tip per match/);
    const sql = manager.query.mock.calls
      .map((c: unknown[]) => c)
      .find((c: unknown[]) => String(c[0]).includes('SELECT 1 FROM tips'));
    expect(sql[0]).toContain('"fixtureKey" = $2');
    expect(sql[0]).not.toContain('pick');
    expect(sql[1][1]).toBe('arsenal | chelsea');
  });

  it('saves the fixture key with the tip', async () => {
    const { svc, tipRepoInTx } = setup();
    await svc.postTip(tipster, {
      ...validTip(),
      match: 'Chelsea - Arsenal FC',
    });
    expect(tipRepoInTx.create.mock.calls[0][0].fixtureKey).toBe(
      'arsenal | chelsea',
    );
  });

  it('per-user limit: post attempts per minute (not only per IP)', async () => {
    const { svc } = setup();
    let last: unknown;
    for (let i = 0; i < 13; i++)
      last = await svc.postTip(tipster, validTip()).catch((e) => e);
    expect((last as { getStatus?: () => number }).getStatus?.()).toBe(429);
  });

  it('a duplicate caught by the unique index is also a 409', async () => {
    const { svc, tipRepoInTx } = setup();
    tipRepoInTx.save.mockRejectedValueOnce({
      code: '23505',
      constraint: 'UQ_tips_tipster_fixture',
    });
    await expect(svc.postTip(tipster, validTip())).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('TipstersService: lock window, edits and withdrawing (H2)', () => {
  const tipster = user({}, ['user', 'tipster']);
  const fresh = (over: Partial<Tip> = {}) =>
    tipRow({ createdAt: new Date(Date.now() - 2 * 60_000), ...over });

  it('edits the reasoning of a pending tip more than 5 minutes before kickoff', async () => {
    const { svc, tipRepoInTx } = setup();
    const r = await svc.updateTip(tipster, TID, { reasoning: 'Better form' });
    expect(r.reasoning).toBe('Better form');
    expect(tipRepoInTx.findOne.mock.calls[0][0]).toMatchObject({
      where: { id: TID, tipsterId: PID },
      lock: { mode: 'pessimistic_write' },
    });
  });

  it('pick and odds cannot change (H1b)', async () => {
    const { svc, tipRepoInTx } = setup();
    await expect(svc.updateTip(tipster, TID, { odds: 2.1 })).rejects.toThrow(
      /odds cannot change/,
    );
    await expect(
      svc.updateTip(tipster, TID, { pick: 'Away win' }),
    ).rejects.toThrow(/pick cannot change/);
    expect(tipRepoInTx.save).not.toHaveBeenCalled();
  });

  it('locked from 5 minutes before kickoff, forever', async () => {
    for (const kickoff of [inMin(4), inMin(-60)]) {
      const { svc } = setup({ ownTip: fresh({ kickoffTime: kickoff }) });
      await expect(svc.updateTip(tipster, TID, validTip())).rejects.toThrow(
        /locked/,
      );
      await expect(svc.withdrawTip(tipster, TID)).rejects.toThrow(/locked/);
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
    const { svc } = setup({ ownTip: fresh({ status: TipStatus.VOID }) });
    await expect(svc.withdrawTip(tipster, TID)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it("another tipster's tip is not found", async () => {
    const { svc } = setup({ ownTip: null });
    await expect(svc.withdrawTip(tipster, TID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('withdraws within 10 minutes of posting: a soft delete, never a DELETE', async () => {
    const { svc, tipRepoInTx } = setup({ ownTip: fresh() });
    const r = await svc.withdrawTip(tipster, TID);
    expect(r.withdrawnAt).toBeInstanceOf(Date);
    expect(tipRepoInTx.save.mock.calls[0][0].withdrawnAt).toBeInstanceOf(Date);
    expect(tipRepoInTx.delete).not.toHaveBeenCalled();
  });

  it('refuses to withdraw more than 10 minutes after posting', async () => {
    const { svc, tipRepoInTx } = setup({
      ownTip: tipRow({ createdAt: new Date(Date.now() - 11 * 60_000) }),
    });
    await expect(svc.withdrawTip(tipster, TID)).rejects.toThrow(
      /within 10 minutes/,
    );
    expect(tipRepoInTx.save).not.toHaveBeenCalled();
  });

  it('a withdrawn tip cannot be edited or withdrawn again', async () => {
    const { svc } = setup({ ownTip: fresh({ withdrawnAt: new Date() }) });
    await expect(
      svc.updateTip(tipster, TID, { reasoning: 'x y z' }),
    ).rejects.toThrow(/withdrew/);
    await expect(svc.withdrawTip(tipster, TID)).rejects.toThrow(/withdrew/);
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
      withdrawnCount: 0,
    });
  });

  it('a page past the end is a 404 (page 1 always exists)', async () => {
    const { svc, qb } = setup();
    qb.getManyAndCount.mockResolvedValue([[], 25]);
    await expect(svc.getPublic('kofi_tips', 3, 20)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.getPublic('kofi_tips', 2, 20)).resolves.toBeTruthy();
    qb.getManyAndCount.mockResolvedValue([[], 0]);
    await expect(svc.getPublic('kofi_tips', 1, 20)).resolves.toBeTruthy();
  });

  it('public tips carry the edit log and the admin odds correction', async () => {
    const { svc, tips, dataSource } = setup();
    tips.find.mockImplementation(async (o: any) =>
      o?.where?.status === TipStatus.PENDING
        ? [tipRow({ oddsCorrectedAt: new Date('2027-01-05') })]
        : [],
    );
    dataSource.manager.query.mockImplementation(async (sql: string) =>
      sql.includes('FROM tipster_tip_edits')
        ? [
            {
              tipId: TID,
              actor: 'tipster',
              changes: { reasoning: { from: 'a', to: 'b' } },
              editedAt: new Date('2027-01-04'),
            },
            {
              tipId: TID,
              actor: 'admin',
              changes: { odds: { from: 2.5, to: 1.85 } },
              editedAt: new Date('2027-01-05'),
            },
          ]
        : [],
    );
    const r: any = await svc.getPublic('kofi_tips');
    expect(r.upcoming[0].oddsCorrectedAt).toEqual(new Date('2027-01-05'));
    expect(r.upcoming[0].editedAt).toEqual(new Date('2027-01-04'));
    expect(r.upcoming[0].edits).toEqual([
      {
        by: 'tipster',
        field: 'reasoning',
        from: 'a',
        to: 'b',
        at: expect.any(Date),
      },
      { by: 'admin', field: 'odds', from: 2.5, to: 1.85, at: expect.any(Date) },
    ]);
    // the admin's reason stays internal
    expect(JSON.stringify(r)).not.toContain('reason"');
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
        return [row('ranked', 14, 6), row('newbie', 2, 0)];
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
    // the aggregate only reads active tipsters and leaves withdrawn tips out
    expect(dataSource.query.mock.calls[0][0]).toContain(
      `WHERE tp.status = 'active'`,
    );
    expect(dataSource.query.mock.calls[0][0]).toContain(
      `t."withdrawnAt" IS NULL`,
    );
  });

  it('ranking needs 20 settled tips and sorts by win rate by default (H1c)', async () => {
    const { svc, dataSource } = setup();
    dataSource.query.mockResolvedValue([]);
    await svc.listPublic();
    const [sql, params] = dataSource.query.mock.calls[0];
    expect(params[0]).toBe(20);
    expect(sql).toMatch(
      /ORDER BY \(won \+ lost >= \$1\) DESC, CASE WHEN won \+ lost > 0/,
    );
  });
});

describe('TipstersService: admin review', () => {
  const admin = user({ id: 'admin1' }, ['admin']);
  const roleSql = (m: any) =>
    m.query.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((s: string) => s.includes('user_roles'));

  it('approve re-runs every profile check and refuses with the problem (M5)', async () => {
    for (const over of [
      { bio: 'Message me on watsap for VIP' },
      { displayName: 'S.S.B Tips' },
      { leagues: ['Premier League', 'Sure win league'] },
    ]) {
      const { svc, profileRepoInTx } = setup({
        profile: profile({
          status: TipsterStatus.PENDING,
          approvedAt: null,
          ...over,
        }),
      });
      await expect(svc.approve(admin, PID)).rejects.toThrow(/Cannot approve/);
      expect(profileRepoInTx.save).not.toHaveBeenCalled();
    }
  });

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

describe('TipstersService: cache generations (M1)', () => {
  it('a lost version key starts a new generation, never an old one, with a long explicit ttl', async () => {
    const { svc, store, cache } = setup();
    const tipster = user({}, ['user', 'tipster']);
    const v1 = await svc.cacheVersion();
    expect(v1).toBeGreaterThan(1e15);
    await svc.postTip(tipster, validTip()); // invalidates
    const v2 = await svc.cacheVersion();
    expect(v2).toBeGreaterThan(v1);
    store.delete('tipsters:version'); // the store dropped the key
    const v3 = await svc.cacheVersion();
    expect([v1, v2]).not.toContain(v3);
    for (const call of cache.set.mock.calls.filter(
      (c: unknown[]) => c[0] === 'tipsters:version',
    ))
      expect(call[2]).toBeGreaterThanOrEqual(24 * 3600 * 1000);
  });

  it('tip writes also move the tips generation (admin lists of tipster tips)', async () => {
    const { svc, tipsService } = setup();
    await svc.postTip(user({}, ['user', 'tipster']), validTip());
    expect(tipsService.invalidateCache).toHaveBeenCalled();
  });
});

describe('TipstersService: fixed fields and the edit log (H1)', () => {
  const tipster = user({}, ['user', 'tipster']);

  it.each([
    [{ match: 'Arsenal vs Spurs' }, /match cannot change/],
    [{ league: 'FA Cup' }, /league cannot change/],
    [{ kickoffTime: inMin(200).toISOString() }, /kickoff cannot change/],
    [
      { category: 'BTTS', pick: 'Both teams to score: Yes' },
      /market cannot change/,
    ],
  ])('refuses changing a fixed field (%#)', async (body, msg) => {
    const { svc, tipRepoInTx } = setup();
    await expect(svc.updateTip(tipster, TID, body)).rejects.toThrow(msg);
    expect(tipRepoInTx.save).not.toHaveBeenCalled();
  });

  it('accepts fixed fields sent back unchanged and logs only real changes', async () => {
    const own = tipRow();
    const { svc, tipEditRepo } = setup({ ownTip: own });
    const r = await svc.updateTip(tipster, TID, {
      match: ' arsenal  vs chelsea ',
      league: 'Premier League',
      kickoffTime: new Date(own.kickoffTime).toISOString(),
      category: 'Full Time',
      pick: 'Home win',
      odds: 1.85,
      reasoning: 'Chelsea missing two defenders.',
    });
    expect(r.reasoning).toBe('Chelsea missing two defenders.');
    expect(r.editedAt).toBeInstanceOf(Date);
    expect(r.edits).toEqual([
      expect.objectContaining({ by: 'tipster', field: 'reasoning' }),
    ]);
    expect(tipEditRepo.save).toHaveBeenCalledTimes(1);
    expect(tipEditRepo.create.mock.calls[0][0]).toEqual({
      tipId: TID,
      tipsterId: PID,
      actor: 'tipster',
      changes: {
        reasoning: { from: null, to: 'Chelsea missing two defenders.' },
      },
    });
  });

  it('no real change writes nothing', async () => {
    const { svc, tipEditRepo, tipRepoInTx } = setup();
    await svc.updateTip(tipster, TID, { odds: 1.85 });
    expect(tipEditRepo.save).not.toHaveBeenCalled();
    expect(tipRepoInTx.save).not.toHaveBeenCalled();
  });

  it('odds cannot change on edit, even to a valid price', async () => {
    const { svc } = setup();
    await expect(svc.updateTip(tipster, TID, { odds: 12 })).rejects.toThrow(
      /odds cannot change/,
    );
  });

  it('own views carry postedAt (server time) and editedAt', async () => {
    const { svc, tipRepoInTx } = setup();
    const posted = new Date('2027-01-05T10:00:00Z');
    tipRepoInTx.save.mockImplementationOnce(async (x: object) =>
      Object.assign(new Tip(), { id: TID, ...x, createdAt: posted }),
    );
    const r = await svc.postTip(tipster, validTip());
    expect(r.postedAt).toEqual(posted);
    expect(r.editedAt).toBeNull();
  });
});

describe('TipstersService: daily cap counts posts made (L3)', () => {
  it('reads the per-day post counter and adds one per post', async () => {
    const { svc, manager } = setup({ postedToday: 3 });
    await svc.postTip(user({}, ['user', 'tipster']), validTip());
    const sqls = manager.query.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      sqls.some((q: string) => q.includes('FROM tipster_daily_posts')),
    ).toBe(true);
    expect(
      sqls.some((q: string) => q.includes('INSERT INTO tipster_daily_posts')),
    ).toBe(true);
    // the old count of tips that still exist is gone
    expect(
      sqls.some((q: string) => q.includes('FROM tips WHERE "tipsterId"')),
    ).toBe(false);
  });

  it('withdrawing does not touch the counter', async () => {
    const { svc, manager } = setup({
      ownTip: tipRow({ createdAt: new Date(Date.now() - 60_000) }),
    });
    await svc.withdrawTip(user({}, ['user', 'tipster']), TID);
    const sqls = manager.query.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(sqls.some((q: string) => q.includes('tipster_daily_posts'))).toBe(
      false,
    );
  });
});

describe('TipstersService: display name review and profile log (M2)', () => {
  it('after approval a new display name waits for review; the public keeps the old one', async () => {
    const { svc, profileRepoInTx, profileEditRepo } = setup();
    const r = await svc.updateMine(user(), { displayName: 'Kofi M' });
    expect(r.profile.displayName).toBe('Kofi');
    expect(r.profile.pendingDisplayName).toBe('Kofi M');
    expect(profileRepoInTx.save.mock.calls[0][0].displayName).toBe('Kofi');
    expect(profileEditRepo.insert.mock.calls[0][0]).toEqual([
      expect.objectContaining({
        field: 'displayName',
        action: 'requested',
        oldValue: 'Kofi',
        newValue: 'Kofi M',
        profileId: PID,
      }),
    ]);
  });

  it('bio and league edits wait for review too; the public keeps the old ones', async () => {
    const { svc, profileEditRepo } = setup();
    const r = await svc.updateMine(user(), {
      bio: 'New bio about the PL.',
      leagues: ['La Liga'],
    });
    expect(r.profile.bio).toBe('Premier League and Ghana football.');
    expect(r.profile.pendingBio).toBe('New bio about the PL.');
    expect(r.profile.leagues).toEqual(['Premier League']);
    expect(r.profile.pendingLeagues).toEqual(['La Liga']);
    expect(
      profileEditRepo.insert.mock.calls[0][0].map((e: any) => [
        e.field,
        e.action,
      ]),
    ).toEqual([
      ['bio', 'requested'],
      ['leagues', 'requested'],
    ]);
  });

  it('before approval the name changes directly, without a log', async () => {
    const { svc, profileEditRepo } = setup({
      profile: profile({ status: TipsterStatus.PENDING, approvedAt: null }),
    });
    const r = await svc.updateMine(user(), { displayName: 'Kofi M' });
    expect(r.profile.displayName).toBe('Kofi M');
    expect(profileEditRepo.insert).not.toHaveBeenCalled();
  });

  it('refuses contact details and the site name', async () => {
    const { svc } = setup();
    await expect(
      svc.updateMine(user(), { bio: 'DM me on WhatsApp' }),
    ).rejects.toThrow(/contact/);
    await expect(
      svc.updateMine(user(), { displayName: 'Success Secrets Bet' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('admin approves or rejects the waiting changes together', async () => {
    const waiting = {
      pendingDisplayName: 'Kofi M',
      pendingBio: 'New bio.',
      pendingLeagues: ['La Liga'],
    };
    const a = setup({ profile: profile(waiting) });
    const ok = await a.svc.reviewChanges(user({ id: 'admin1' }), PID, true);
    expect(ok.profile).toMatchObject({
      displayName: 'Kofi M',
      bio: 'New bio.',
      leagues: ['La Liga'],
      pendingDisplayName: null,
      pendingBio: null,
      pendingLeagues: null,
    });
    const b = setup({ profile: profile(waiting) });
    const no = await b.svc.reviewChanges(user({ id: 'admin1' }), PID, false);
    expect(no.profile.displayName).toBe('Kofi');
    expect(no.profile.bio).toBe('Premier League and Ghana football.');
    expect(
      b.profileEditRepo.insert.mock.calls[0][0].every(
        (e: any) => e.action === 'rejected',
      ),
    ).toBe(true);
    const c = setup();
    await expect(
      c.svc.reviewChanges(user({ id: 'admin1' }), PID, true),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('approving a change re-checks it', async () => {
    const { svc } = setup({
      profile: profile({ pendingBio: 'fixed match every day' }),
    });
    await expect(
      svc.reviewChanges(user({ id: 'admin1' }), PID, true),
    ).rejects.toThrow(/Cannot approve/);
  });
});

describe('TipstersService: strikes (H1 d)', () => {
  const admin = user({ id: 'admin1' }, ['admin']);

  it('voids through the settle path and records a strike', async () => {
    const { svc, tips, tipsService, dataSource } = setup();
    tips.findOne = jest.fn().mockResolvedValue(tipRow());
    dataSource.query.mockResolvedValueOnce([[{ strikes: 1 }], 1]); // pg UPDATE ... RETURNING shape
    const r = await svc.strike(admin, TID, 'Kicked off at 15:00, posted 15:20');
    expect(tipsService.updateStatus).toHaveBeenCalledWith(TID, {
      status: TipStatus.VOID,
      resultNotes: expect.stringMatching(
        /^Voided: posted after kick-off.*15:20$/,
      ),
    });
    expect(dataSource.query.mock.calls[0][0]).toContain(
      'strikes = strikes + 1',
    );
    expect(r).toEqual({
      tipId: TID,
      status: TipStatus.VOID,
      strikes: 1,
      considerSuspending: false,
    });
  });

  it('suggests suspending from 3 strikes (no automatic suspension)', async () => {
    const { svc, tips, dataSource, profiles } = setup();
    tips.findOne = jest.fn().mockResolvedValue(tipRow());
    dataSource.query.mockResolvedValueOnce([{ strikes: 3 }]);
    const r = await svc.strike(admin, TID, 'Wrong fixture');
    expect(r.considerSuspending).toBe(true);
    expect(profiles.save).not.toHaveBeenCalled();
  });

  it('a house tip or a repeat strike is refused', async () => {
    const a = setup();
    a.tips.findOne = jest.fn().mockResolvedValue(tipRow({ tipsterId: null }));
    await expect(a.svc.strike(admin, TID, 'x reason')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const b = setup();
    b.tips.findOne = jest.fn().mockResolvedValue(
      tipRow({
        resultNotes: 'Voided: posted after kick-off or wrong fixture. Late',
      }),
    );
    await expect(b.svc.strike(admin, TID, 'again')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('TipstersService: admin odds correction and settle checks (H1d, H2c)', () => {
  const admin = user({ id: 'admin1' }, ['admin']);

  it('corrects the odds, stamps the tip and logs the reason', async () => {
    const { svc, tipRepoInTx, tipEditRepo } = setup();
    tipEditRepo.insert = jest.fn().mockResolvedValue({});
    const r = await svc.correctOdds(admin, TID, 1.6, 'Best price was 1.60');
    expect(r).toMatchObject({ odds: 1.6, previousOdds: 1.85 });
    const saved = tipRepoInTx.save.mock.calls[0][0];
    expect(Number(saved.odds)).toBe(1.6);
    expect(saved.oddsCorrectedAt).toBeInstanceOf(Date);
    expect(tipEditRepo.insert.mock.calls[0][0]).toMatchObject({
      actor: 'admin',
      reason: 'Best price was 1.60',
      changes: { odds: { from: 1.85, to: 1.6 } },
    });
  });

  it('refuses house tips, withdrawn tips, the same odds and odds out of range', async () => {
    const a = setup({ ownTip: tipRow({ tipsterId: null }) });
    await expect(
      a.svc.correctOdds(admin, TID, 1.6, 'why'),
    ).rejects.toBeInstanceOf(NotFoundException);
    const b = setup({ ownTip: tipRow({ withdrawnAt: new Date() }) });
    await expect(b.svc.correctOdds(admin, TID, 1.6, 'why')).rejects.toThrow(
      /withdrew/,
    );
    const c = setup();
    await expect(c.svc.correctOdds(admin, TID, 1.85, 'why')).rejects.toThrow(
      /already/,
    );
    await expect(c.svc.correctOdds(admin, TID, 11, 'why')).rejects.toThrow(
      /between/,
    );
  });

  it('flags a different kickoff from another source and a post close to it', async () => {
    const { svc, tips, dataSource } = setup();
    const kickoff = new Date('2027-01-10T15:00:00Z');
    tips.find.mockResolvedValue([
      tipRow({
        kickoffTime: kickoff,
        createdAt: new Date('2027-01-10T12:30:00Z'),
        fixtureKey: 'arsenal | chelsea',
      }),
    ]);
    dataSource.query.mockResolvedValueOnce([
      {
        id: 'house1',
        match: 'Chelsea v Arsenal FC',
        kickoffTime: new Date('2027-01-10T12:30:00Z'),
        tipsterId: null,
        fixtureKey: null,
      },
      {
        id: 'other',
        match: 'Spurs vs Everton',
        kickoffTime: new Date('2027-01-10T12:30:00Z'),
        tipsterId: null,
        fixtureKey: null,
      },
    ]);
    const r = await svc.settleChecks([TID]);
    expect(r.data[0]).toMatchObject({ tipId: TID, flagged: true });
    expect(r.data[0].flags.map((f) => [f.kind, f.source])).toEqual([
      ['kickoff-differs', 'house'],
      ['posted-near-kickoff', 'house'],
    ]);
  });

  it('no other source -> no flags', async () => {
    const { svc, tips, dataSource } = setup();
    tips.find.mockResolvedValue([tipRow({ fixtureKey: 'arsenal | chelsea' })]);
    dataSource.query.mockResolvedValueOnce([]);
    const r = await svc.settleChecks([TID]);
    expect(r.data[0]).toMatchObject({ flagged: false, flags: [] });
  });

  it('a strike on a withdrawn tip is refused', async () => {
    const { svc, tips } = setup();
    tips.findOne = jest
      .fn()
      .mockResolvedValue(tipRow({ withdrawnAt: new Date() }));
    await expect(svc.strike(admin, TID, 'late post')).rejects.toThrow(
      /withdrew/,
    );
  });
});

describe('TipstersService: sitemap', () => {
  it('lists active handles with their last change', async () => {
    const { svc, dataSource } = setup();
    dataSource.query.mockResolvedValueOnce([
      { handle: 'kofi_tips', lastmod: new Date('2027-01-05T10:00:00Z') },
    ]);
    expect(await svc.sitemap()).toEqual([
      { handle: 'kofi_tips', lastmod: '2027-01-05T10:00:00.000Z' },
    ]);
    expect(dataSource.query.mock.calls[0][0]).toContain(
      "WHERE tp.status = 'active'",
    );
    // profiles without a settled tip are thin pages: left out
    expect(dataSource.query.mock.calls[0][0]).toMatch(
      /HAVING count\(\*\) FILTER \(WHERE t.status IN \('won', 'lost', 'void'\)\) > 0/,
    );
  });
});

describe('TipstersService: QA round 3', () => {
  const admin = user({ id: 'admin1' }, ['admin']);

  describe('same team within 36 hours (H2)', () => {
    it.each([
      'Man Utd vs Liverpool',
      'Man United v Liverpool FC',
      'Manchester Untd vs Liverpool',
      'Manchester United (ENG) vs Liverpool',
      'Liverpool vs Everton',
    ])('refuses "%s" next to Manchester United vs Liverpool', async (match) => {
      const { svc, tipRepoInTx } = setup({
        nearby: [{ match: 'Manchester United vs Liverpool' }],
      });
      const err = await svc
        .postTip(user(), { ...validTip(), match })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as Error).message).toMatch(
        /^You already have a tip involving .+ around this time/,
      );
      expect(tipRepoInTx.save).not.toHaveBeenCalled();
    });
    it('names the team as typed in the new tip', async () => {
      const { svc } = setup({
        nearby: [{ match: 'Tottenham Hotspur vs Arsenal' }],
      });
      await expect(
        svc.postTip(user(), { ...validTip(), match: 'Spurs vs Chelsea' }),
      ).rejects.toThrow(
        'You already have a tip involving Spurs around this time',
      );
    });
    it('allows a different match for both teams', async () => {
      const { svc, tipRepoInTx, manager } = setup({
        nearby: [{ match: 'Manchester City vs Everton' }],
      });
      await svc.postTip(user(), {
        ...validTip(),
        match: 'Manchester United vs Liverpool',
      });
      expect(tipRepoInTx.save).toHaveBeenCalled();
      const sql = manager.query.mock.calls
        .map((c: unknown[]) => String(c[0]))
        .find((q: string) => q.includes('SELECT match FROM tips'));
      expect(sql).toContain("interval '36 hours'");
    });
  });

  describe('per-user limits on edits, withdrawals, profile changes and applications (H1d)', () => {
    it('edits: the 13th in a minute gets 429 before any check runs', async () => {
      const { svc } = setup();
      for (let i = 0; i < 12; i++)
        await svc.updateTip(user(), TID, { reasoning: `Form note ${i}` });
      await expect(
        svc.updateTip(user(), TID, { reasoning: 'one more' }),
      ).rejects.toMatchObject({ status: 429 });
    });
    it('profile changes: the 7th in a minute gets 429', async () => {
      const { svc } = setup();
      for (let i = 0; i < 6; i++)
        await svc.updateMine(user(), { bio: `Ghana football ${i}` });
      await expect(
        svc.updateMine(user(), { bio: 'again' }),
      ).rejects.toMatchObject({ status: 429 });
    });
    it('applications: the 6th in a minute gets 429', async () => {
      const { svc, profiles } = setup({ profile: null });
      const dto = {
        handle: 'kofi_tips',
        displayName: 'Kofi',
        bio: 'Ghana football',
        leagues: [],
      };
      for (let i = 0; i < 5; i++) {
        profiles.findOne.mockResolvedValueOnce(null);
        await svc.apply(user(), dto).catch(() => undefined);
      }
      await expect(svc.apply(user(), dto)).rejects.toMatchObject({
        status: 429,
      });
    });
  });

  it('odds can only be corrected before the tip is settled (L2)', async () => {
    const { svc } = setup({ ownTip: tipRow({ status: TipStatus.WON }) });
    await expect(svc.correctOdds(admin, TID, 1.6, 'price')).rejects.toThrow(
      /already settled/,
    );
  });

  describe('hide reasoning (M3)', () => {
    it('hides the reasoning, logs it with the reason', async () => {
      const { svc, tipRepoInTx, tipEditRepo } = setup({
        ownTip: tipRow({ reasoning: 'call me 0244 then 123456' }),
      });
      tipEditRepo.insert = jest.fn().mockResolvedValue({});
      const r = await svc.hideReasoning(admin, TID, 'Phone number in the text');
      expect(r.reasoningHiddenAt).toBeInstanceOf(Date);
      expect(
        tipRepoInTx.save.mock.calls[0][0].reasoningHiddenAt,
      ).toBeInstanceOf(Date);
      expect(tipEditRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: 'admin',
          reason: 'Phone number in the text',
          changes: { reasoningHidden: { from: false, to: true } },
        }),
      );
    });
    it('refuses a second hide, a tip with no reasoning and a withdrawn tip', async () => {
      const a = setup({
        ownTip: tipRow({ reasoning: 'x', reasoningHiddenAt: new Date() }),
      });
      await expect(a.svc.hideReasoning(admin, TID, 'again')).rejects.toThrow(
        /already hidden/,
      );
      const b = setup({ ownTip: tipRow({ reasoning: null }) });
      await expect(b.svc.hideReasoning(admin, TID, 'why')).rejects.toThrow(
        /no reasoning/,
      );
      const c = setup({
        ownTip: tipRow({ reasoning: 'x', withdrawnAt: new Date() }),
      });
      await expect(c.svc.hideReasoning(admin, TID, 'why')).rejects.toThrow(
        /withdrew/,
      );
      const d = setup({ ownTip: null });
      await expect(
        d.svc.hideReasoning(admin, TID, 'why'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
    it('the tipster cannot edit hidden reasoning', async () => {
      const { svc } = setup({
        ownTip: tipRow({ reasoning: 'x', reasoningHiddenAt: new Date() }),
      });
      await expect(
        svc.updateTip(user(), TID, { reasoning: 'new text' }),
      ).rejects.toThrow(/hid the reasoning/);
    });
    it('the public view shows no reasoning and no old reasoning text in the log', async () => {
      const { svc, profiles, qb, manager } = setup();
      profiles.findOne.mockResolvedValue(profile());
      qb.getManyAndCount.mockResolvedValue([
        [
          tipRow({
            status: TipStatus.WON,
            reasoning: 'secret contact',
            reasoningHiddenAt: new Date(),
          }),
        ],
        1,
      ]);
      manager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM tipster_tip_edits')
          ? [
              {
                tipId: TID,
                actor: 'tipster',
                changes: {
                  reasoning: { from: 'old text', to: 'secret contact' },
                },
                editedAt: new Date(),
              },
            ]
          : [],
      );
      const page = await svc.getPublic('kofi_tips');
      const all = JSON.stringify(page);
      expect(all).not.toContain('secret contact');
      expect(all).not.toContain('old text');
      expect(all).toContain('"reasoningHidden":true');
    });
  });

  it('settle checks find the same fixture under another spelling (H2)', async () => {
    const { svc, tips, dataSource } = setup();
    const kickoff = new Date('2027-01-10T15:00:00Z');
    tips.find.mockResolvedValue([
      tipRow({
        match: 'Man Utd vs Liverpool',
        kickoffTime: kickoff,
        createdAt: new Date('2027-01-09T12:00:00Z'),
        fixtureKey: 'liverpool | man utd',
      }),
    ]);
    dataSource.query.mockResolvedValueOnce([
      {
        id: 'house1',
        match: 'Manchester United v Liverpool FC',
        // 30 hours later: another kickoff for the same fixture
        kickoffTime: new Date('2027-01-11T21:00:00Z'),
        tipsterId: null,
        fixtureKey: null,
      },
      {
        id: 'city',
        match: 'Manchester City vs Liverpool',
        kickoffTime: new Date('2027-01-10T12:00:00Z'),
        tipsterId: null,
        fixtureKey: null,
      },
    ]);
    const r = await svc.settleChecks([TID]);
    expect(r.data[0].flags.map((f) => [f.kind, f.source])).toEqual([
      ['kickoff-differs', 'house'],
    ]);
  });
});

describe('TipstersService: QA round 4', () => {
  const admin = user({ id: 'admin1' }, ['admin']);

  describe('same kickoff hedging (H1)', () => {
    const kickoff = new Date('2027-01-10T15:00:00Z');
    const own = (id: string, match: string) => ({
      id,
      match,
      kickoffTime: kickoff,
      tipsterId: PID,
      fixtureKey: null,
    });

    it('flags three nickname tips at one kickoff, with the count', async () => {
      const { svc, tips, dataSource } = setup();
      tips.find.mockResolvedValue([
        tipRow({
          match: 'Manchester United vs Liverpool',
          kickoffTime: kickoff,
          createdAt: new Date('2027-01-09T12:00:00Z'),
          fixtureKey: 'liverpool | manchester united',
        }),
      ]);
      dataSource.query.mockResolvedValueOnce([
        own(TID, 'Manchester United vs Liverpool'),
        own('t2', 'The Red Devils vs The Reds'),
        own('t3', 'MUN vs LIV'),
      ]);
      const r = await svc.settleChecks([TID]);
      expect(r.data[0].flagged).toBe(true);
      expect(r.data[0].flags).toContainEqual({
        kind: 'same-kickoff',
        source: 'own',
        kickoffTime: kickoff,
        count: 3,
      });
    });

    it('one tip at that kickoff, or another tipster at the same time, is not flagged', async () => {
      const { svc, tips, dataSource } = setup();
      tips.find.mockResolvedValue([
        tipRow({
          match: 'Arsenal vs Chelsea',
          kickoffTime: kickoff,
          createdAt: new Date('2027-01-09T12:00:00Z'),
          fixtureKey: 'arsenal | chelsea',
        }),
      ]);
      dataSource.query.mockResolvedValueOnce([
        own(TID, 'Arsenal vs Chelsea'),
        { ...own('x', 'Real Madrid vs Getafe'), tipsterId: 'someone-else' },
        { ...own('h', 'Lazio vs Roma'), tipsterId: null },
      ]);
      const r = await svc.settleChecks([TID]);
      expect(r.data[0].flags.some((f) => f.kind === 'same-kickoff')).toBe(
        false,
      );
    });

    it('withdrawn tips are not counted (the query skips them)', async () => {
      const { svc, tips, dataSource } = setup();
      tips.find.mockResolvedValue([
        tipRow({ kickoffTime: kickoff, fixtureKey: 'arsenal | chelsea' }),
      ]);
      dataSource.query.mockResolvedValueOnce([own(TID, 'Arsenal vs Chelsea')]);
      await svc.settleChecks([TID]);
      expect(dataSource.query.mock.calls[0][0]).toContain(
        '"withdrawnAt" IS NULL',
      );
    });

    it('the admin drawer lists same-kickoff groups', async () => {
      const { svc, profiles, dataSource } = setup();
      profiles.findOne.mockResolvedValue(profile());
      dataSource.query.mockImplementation(async (sql: string) =>
        sql.includes('SELECT match, "kickoffTime" FROM tips')
          ? [
              {
                match: 'MUN vs LIV',
                kickoffTime: new Date(kickoff.getTime() + 10 * 60_000),
              },
              {
                match: 'The Red Devils vs The Reds',
                kickoffTime: new Date(kickoff.getTime() + 5 * 60_000),
              },
              { match: 'Manchester United vs Liverpool', kickoffTime: kickoff },
              {
                match: 'Arsenal vs Chelsea',
                kickoffTime: new Date(kickoff.getTime() + 3 * 3_600_000),
              },
            ]
          : [],
      );
      const d = await svc.adminGet(PID);
      expect(d.sameKickoff).toEqual([
        {
          kickoffTime: kickoff,
          lastKickoffTime: new Date(kickoff.getTime() + 10 * 60_000),
          count: 3,
          matches: [
            'Manchester United vs Liverpool',
            'The Red Devils vs The Reds',
            'MUN vs LIV',
          ],
        },
      ]);
      const sql = dataSource.query.mock.calls
        .map((c: any[]) => c[0] as string)
        .find((s: string) =>
          s.includes('SELECT match, "kickoffTime" FROM tips'),
        );
      expect(sql).toContain('"withdrawnAt" IS NULL');
    });
  });

  describe('near-identical kickoffs and duplicate warnings (QA4 M1, L1)', () => {
    const kickoff = new Date('2027-01-10T17:00:00Z');
    const at = (min: number) => new Date(kickoff.getTime() + min * 60_000);
    const own = (id: string, match: string, min: number) => ({
      id,
      match,
      kickoffTime: at(min),
      tipsterId: PID,
      fixtureKey: null,
    });

    it('17:00 / 17:05 / 17:15 own tips are flagged together', async () => {
      const { svc, tips, dataSource } = setup();
      tips.find.mockResolvedValue([
        tipRow({
          match: 'Manchester United vs Liverpool',
          kickoffTime: kickoff,
          createdAt: new Date('2027-01-09T12:00:00Z'),
          fixtureKey: 'liverpool | manchester united',
        }),
      ]);
      dataSource.query.mockResolvedValueOnce([
        own(TID, 'Manchester United vs Liverpool', 0),
        own('t2', 'The Red Devils vs The Reds', 5),
        own('t3', 'MUN vs LIV', 15),
        own('t4', 'Arsenal vs Chelsea', 16),
      ]);
      const r = await svc.settleChecks([TID]);
      expect(r.data[0].flags).toContainEqual({
        kind: 'same-kickoff',
        source: 'own',
        kickoffTime: kickoff,
        count: 3,
      });
    });

    it('own tips 20 minutes apart are not flagged', async () => {
      const { svc, tips, dataSource } = setup();
      tips.find.mockResolvedValue([
        tipRow({ kickoffTime: kickoff, fixtureKey: 'arsenal | chelsea' }),
      ]);
      dataSource.query.mockResolvedValueOnce([
        own(TID, 'Arsenal vs Chelsea', 0),
        own('t2', 'Lazio vs Roma', 20),
      ]);
      const r = await svc.settleChecks([TID]);
      expect(r.data[0].flags.some((f) => f.kind === 'same-kickoff')).toBe(
        false,
      );
    });

    it('several house tips with the same different kickoff give one warning line', async () => {
      const { svc, tips, dataSource } = setup();
      tips.find.mockResolvedValue([
        tipRow({
          match: 'Arsenal vs Chelsea',
          kickoffTime: kickoff,
          createdAt: new Date('2027-01-09T12:00:00Z'),
          fixtureKey: 'arsenal | chelsea',
        }),
      ]);
      const house = (id: string) => ({
        id,
        match: 'Arsenal vs Chelsea',
        kickoffTime: at(120),
        tipsterId: null,
        fixtureKey: 'arsenal | chelsea',
      });
      dataSource.query.mockResolvedValueOnce([
        house('h1'),
        house('h2'),
        house('h3'),
        house('h4'),
        house('h5'),
        house('h6'),
        house('h7'),
        house('h8'),
        house('h9'),
      ]);
      const r = await svc.settleChecks([TID]);
      expect(r.data[0].flags).toEqual([
        { kind: 'kickoff-differs', source: 'house', kickoffTime: at(120) },
      ]);
    });

    it('sameKickoffGroups chains kickoffs 15 minutes apart, newest group first', () => {
      const g = sameKickoffGroups([
        { match: 'A vs B', kickoffTime: at(0) },
        { match: 'C vs D', kickoffTime: at(15) },
        { match: 'E vs F', kickoffTime: at(31) },
        { match: 'G vs H', kickoffTime: at(600) },
        { match: 'I vs J', kickoffTime: at(600) },
      ]);
      expect(g.map((x) => [x.count, x.matches])).toEqual([
        [2, ['G vs H', 'I vs J']],
        [2, ['A vs B', 'C vs D']],
      ]);
    });
  });

  describe('which admin acted (Low)', () => {
    it('odds correction and hidden reasoning record the admin id', async () => {
      const a = setup();
      a.tipEditRepo.insert = jest.fn().mockResolvedValue({});
      await a.svc.correctOdds(admin, TID, 1.6, 'Best price was 1.60');
      expect(a.tipEditRepo.insert.mock.calls[0][0]).toMatchObject({
        actor: 'admin',
        adminId: 'admin1',
      });
      const b = setup({ ownTip: tipRow({ reasoning: 'some text' }) });
      b.tipEditRepo.insert = jest.fn().mockResolvedValue({});
      await b.svc.hideReasoning(admin, TID, 'Contact in text');
      expect(b.tipEditRepo.insert.mock.calls[0][0]).toMatchObject({
        adminId: 'admin1',
      });
    });

    it('a strike writes an admin-only log row with the admin id and reason', async () => {
      const { svc, tips, dataSource, profileEditRepo } = setup();
      tips.findOne = jest.fn().mockResolvedValue(tipRow());
      dataSource.query.mockResolvedValueOnce([{ strikes: 1 }]);
      await svc.strike(admin, TID, 'Posted after kick-off');
      expect(dataSource.getRepository).toHaveBeenCalledWith(TipsterTipEdit);
      expect(profileEditRepo.insert).toHaveBeenCalledWith({
        tipId: TID,
        tipsterId: PID,
        actor: 'admin',
        adminId: 'admin1',
        reason: 'Posted after kick-off',
        changes: { strike: { from: false, to: true } },
      });
    });

    it('name and bio decisions record the admin id', async () => {
      const { svc, profileEditRepo } = setup({
        profile: profile({
          pendingDisplayName: 'Kofi Picks',
          pendingBio: 'New bio text',
        }),
      });
      await svc.reviewChanges(admin, PID, true);
      const rows = profileEditRepo.insert.mock.calls[0][0];
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.adminId).toBe('admin1');
    });

    const logRows = [
      {
        tipId: TID,
        actor: 'admin',
        changes: { odds: { from: 1.85, to: 1.6 } },
        editedAt: new Date(),
        reason: 'Best price',
        adminEmail: 'ops@example.com',
      },
      {
        tipId: TID,
        actor: 'admin',
        changes: { strike: { from: false, to: true } },
        editedAt: new Date(),
        reason: 'Late post',
        adminEmail: 'ops@example.com',
      },
    ];

    it('the admin drawer shows who acted and the strike entry', async () => {
      const { svc, profiles, tips, manager } = setup();
      profiles.findOne.mockResolvedValue(profile());
      tips.find.mockResolvedValue([tipRow()]);
      manager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM tipster_tip_edits') ? logRows : [],
      );
      const d = await svc.adminGet(PID);
      expect(manager.query.mock.calls[0][0]).toContain('LEFT JOIN users');
      const edits = d.recentTips[0].edits;
      expect(edits.map((e: any) => [e.field, e.adminName, e.reason])).toEqual([
        ['odds', 'ops@example.com', 'Best price'],
        ['strike', 'ops@example.com', 'Late post'],
      ]);
    });

    it('the public page never shows the admin or the strike entry', async () => {
      const { svc, profiles, qb, manager } = setup();
      profiles.findOne.mockResolvedValue(profile());
      qb.getManyAndCount.mockResolvedValue([
        [tipRow({ status: TipStatus.WON })],
        1,
      ]);
      manager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM tipster_tip_edits') ? logRows : [],
      );
      const all = JSON.stringify(await svc.getPublic('kofi_tips'));
      expect(all).not.toContain('ops@example.com');
      expect(all).not.toContain('Late post');
      expect(all).not.toContain('"strike"');
      expect(all).not.toContain('adminName');
    });

    it('the profile log in the drawer includes the admin email', async () => {
      const { svc, profiles, dataSource } = setup();
      profiles.findOne.mockResolvedValue(profile());
      dataSource.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM tipster_profile_edits')
          ? [
              {
                field: 'displayName',
                action: 'approved',
                oldValue: 'Kofi',
                newValue: 'Kofi Picks',
                editedAt: new Date(),
                adminEmail: 'ops@example.com',
              },
            ]
          : [],
      );
      const d = await svc.adminGet(PID);
      expect(d.profileEdits[0]).toMatchObject({
        field: 'displayName',
        adminName: 'ops@example.com',
      });
    });
  });
});
