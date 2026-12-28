import {
  BadRequestException,
  ConflictException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { LOCK_PROMO_PRUNE, PromotionsService } from './promotions.service';
import { Partner } from './entities/partner.entity';

const ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2027-03-10T12:00:00Z');

function partner(over: Partial<Partner> = {}): Partner {
  return Object.assign(new Partner(), {
    id: ID,
    name: '1xBet',
    slug: '1xbet',
    logo: null,
    logoHash: null,
    logoMime: null,
    logoWidth: null,
    logoHeight: null,
    logoBytes: null,
    affiliateUrl: 'https://refpa.example.com/L?tag=abc',
    promoCode: 'SSB',
    bonusHeadline: '200% bonus',
    bonusTerms: null,
    paymentMethods: [],
    countries: [],
    placements: ['tip_line', 'home', 'dashboard', 'list_row', 'bookmakers'],
    weight: 10,
    active: true,
    startsAt: null,
    endsAt: null,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  });
}

function setup(
  opts: {
    rows?: Partner[];
    settings?: { listRowEnabled: boolean; vipHidePlacements: string[] };
    findOne?: Partner | null;
  } = {},
) {
  const qb: any = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(opts.rows ?? [partner()]),
    getRawOne: jest.fn().mockResolvedValue({ max: 4 }),
    getCount: jest.fn().mockResolvedValue(0),
    getOne: jest.fn(),
  };
  const partners: any = {
    createQueryBuilder: jest.fn(() => qb),
    findOne: jest.fn().mockResolvedValue(opts.findOne ?? null),
    find: jest.fn().mockResolvedValue([]),
    create: jest.fn((x) => Object.assign(new Partner(), x)),
    save: jest.fn(async (x) => ({
      ...x,
      id: x.id ?? ID,
      createdAt: NOW,
      updatedAt: NOW,
    })),
    update: jest.fn(),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    count: jest.fn().mockResolvedValue(1),
    query: jest.fn(),
  };
  const clicks: any = { insert: jest.fn(), query: jest.fn() };
  const stats: any = { query: jest.fn().mockResolvedValue([]) };
  const settingsRepo: any = {
    findOne: jest.fn().mockResolvedValue({
      id: 1,
      ...(opts.settings ?? {
        listRowEnabled: false,
        vipHidePlacements: ['home', 'dashboard', 'list_row'],
      }),
    }),
    save: jest.fn(),
  };
  const store = new Map<string, unknown>();
  const cache: any = {
    get: jest.fn(async (k: string) => store.get(k)),
    set: jest.fn(async (k: string, v: unknown) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
  };
  const config: any = {
    jwtSecret: 'j'.repeat(48),
    frontendUrl: 'https://successsecretsbet.example',
  };
  const lock = { locked: true };
  const runner: any = {
    connect: jest.fn(),
    release: jest.fn(),
    query: jest.fn(async (sql: string) =>
      sql.includes('pg_try_advisory_lock') ? [{ locked: lock.locked }] : [],
    ),
  };
  const dataSource: any = { createQueryRunner: jest.fn(() => runner) };
  const svc = new PromotionsService(
    partners,
    clicks,
    stats,
    settingsRepo,
    cache,
    config,
    dataSource,
  );
  return {
    svc,
    partners,
    clicks,
    stats,
    settingsRepo,
    cache,
    qb,
    store,
    runner,
    lock,
  };
}

describe('PromotionsService: placement lists', () => {
  it('VIPs get nothing for home, dashboard and list_row but keep tip_line and bookmakers', async () => {
    const { svc } = setup({
      settings: {
        listRowEnabled: true,
        vipHidePlacements: ['home', 'dashboard', 'list_row'],
      },
    });
    const opts = { country: 'GH', vip: true, now: NOW };
    expect((await svc.listForPlacement('home', opts)).items).toEqual([]);
    expect((await svc.listForPlacement('dashboard', opts)).items).toEqual([]);
    expect((await svc.listForPlacement('list_row', opts)).items).toEqual([]);
    expect((await svc.listForPlacement('tip_line', opts)).items).toHaveLength(
      1,
    );
    expect((await svc.listForPlacement('bookmakers', opts)).items).toHaveLength(
      1,
    );
    // Non-VIP sees home.
    expect(
      (await svc.listForPlacement('home', { ...opts, vip: false })).items,
    ).toHaveLength(1);
  });

  it('list_row is empty while the admin switch is off (the default)', async () => {
    const { svc } = setup();
    const r = await svc.listForPlacement('list_row', {
      country: 'GH',
      vip: false,
      now: NOW,
    });
    expect(r).toEqual({ placement: 'list_row', items: [] });
  });

  it('applies country and date rules per request on top of the cached snapshot', async () => {
    const { svc, qb } = setup({
      rows: [
        partner({ id: 'a', slug: 'a', countries: ['GH'] }),
        partner({ id: 'b', slug: 'b', countries: ['NG'] }),
        partner({
          id: 'c',
          slug: 'c',
          endsAt: new Date('2027-03-10T13:00:00Z'),
        }),
      ],
    });
    const ids = async (country: string | null, now: Date) =>
      (
        await svc.listForPlacement('bookmakers', { country, vip: false, now })
      ).items.map((i) => i.id);
    expect(await ids('GH', NOW)).toEqual(['a', 'c']);
    expect(await ids('NG', NOW)).toEqual(['b', 'c']);
    expect(await ids(null, NOW)).toEqual(['c']);
    // 'c' expired an hour later: hidden although the snapshot is still cached.
    expect(await ids('GH', new Date('2027-03-10T13:00:00Z'))).toEqual(['a']);
    expect(qb.getMany).toHaveBeenCalledTimes(1);
  });

  it('only reads active partners that list the placement', async () => {
    const { svc, qb } = setup();
    await svc.listForPlacement('tip_line', {
      country: 'GH',
      vip: false,
      now: NOW,
    });
    expect(qb.where).toHaveBeenCalledWith('p.active = true');
    expect(qb.andWhere).toHaveBeenCalledWith(':placement = ANY(p.placements)', {
      placement: 'tip_line',
    });
  });

  it('public items carry the click URL, never the affiliate URL', async () => {
    const { svc } = setup();
    const r = await svc.listForPlacement('tip_line', {
      country: 'GH',
      vip: false,
      now: NOW,
      tipId: '22222222-2222-4222-8222-222222222222',
    });
    expect(JSON.stringify(r)).not.toContain('refpa.example.com');
    expect(r.items[0].clickUrl).toBe(
      '/api/go/1xbet?p=tip_line&t=22222222-2222-4222-8222-222222222222',
    );
  });
});

describe('PromotionsService: redirect', () => {
  const ctx = {
    placement: 'tip_line',
    tipId: null,
    ip: '41.66.1.2',
    country: 'GH',
  };

  it('redirects only to the stored URL, whatever the request carries', async () => {
    const { svc, partners } = setup({ findOne: partner() });
    const url = await svc.resolveClick(
      '1xbet',
      {
        ...ctx,
        placement: 'https://evil.example',
        tipId: 'https://evil.example',
      },
      NOW,
    );
    expect(url).toBe('https://refpa.example.com/L?tag=abc');
    expect(partners.findOne).toHaveBeenCalledWith({
      where: { slug: '1xbet', active: true },
    });
  });

  it('first click of the day: claims the unique slot and counts clicks + uniqueClicks', async () => {
    const { svc, clicks, stats } = setup({ findOne: partner() });
    clicks.query.mockResolvedValueOnce([{ id: '1' }]);
    await svc.resolveClick(
      '1xbet',
      { ...ctx, tipId: '22222222-2222-4222-8222-222222222222' },
      NOW,
    );
    const [claimSql, claimParams] = clicks.query.mock.calls[0];
    expect(claimSql).toMatch(
      /ON CONFLICT \("partnerId", "visitorHash"\) WHERE "firstOfDay" DO NOTHING/,
    );
    expect(claimParams.slice(0, 4)).toEqual([
      ID,
      'tip_line',
      '22222222-2222-4222-8222-222222222222',
      'GH',
    ]);
    expect(claimParams[4]).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(claimParams)).not.toContain('41.66.1.2');
    expect(clicks.insert).not.toHaveBeenCalled();
    const [sql, params] = stats.query.mock.calls[0];
    expect(sql).toMatch(
      /ON CONFLICT \("partnerId", placement, day\) DO UPDATE/,
    );
    expect(sql).toMatch(
      /"uniqueClicks" = promo_daily_stats\."uniqueClicks" \+ EXCLUDED\."uniqueClicks"/,
    );
    expect(params).toEqual([ID, 'tip_line', '2027-03-10', 0, 1, 1]);
  });

  it('repeat click the same day: stored as a normal row, counts clicks but not uniqueClicks', async () => {
    const { svc, clicks, stats } = setup({ findOne: partner() });
    clicks.query.mockResolvedValueOnce([]); // slot already taken
    await svc.resolveClick('1xbet', ctx, NOW);
    expect(clicks.insert.mock.calls[0][0]).toMatchObject({
      partnerId: ID,
      firstOfDay: false,
    });
    expect(stats.query.mock.calls[0][1]).toEqual([
      ID,
      'tip_line',
      '2027-03-10',
      0,
      1,
      0,
    ]);
  });

  it('bad placement / tip id are recorded as unknown / null', async () => {
    const { svc, clicks } = setup({ findOne: partner() });
    await svc.resolveClick(
      '1xbet',
      { ...ctx, placement: ['x'], tipId: 'nope' },
      NOW,
    );
    expect(clicks.query.mock.calls[0][1].slice(1, 3)).toEqual([
      'unknown',
      null,
    ]);
  });

  it('licensing: a country-restricted partner is not linked for other or unknown countries', async () => {
    const restricted = () => partner({ countries: ['GH', 'NG'] });
    const ke = setup({ findOne: restricted() });
    expect(
      await ke.svc.resolveClick('1xbet', { ...ctx, country: 'KE' }, NOW),
    ).toBeNull();
    expect(ke.clicks.query).not.toHaveBeenCalled();
    expect(ke.stats.query).not.toHaveBeenCalled();
    const unknown = setup({ findOne: restricted() });
    expect(
      await unknown.svc.resolveClick('1xbet', { ...ctx, country: null }, NOW),
    ).toBeNull();
    expect(unknown.clicks.query).not.toHaveBeenCalled();
    const gh = setup({ findOne: restricted() });
    expect(await gh.svc.resolveClick('1xbet', ctx, NOW)).toBe(
      'https://refpa.example.com/L?tag=abc',
    );
    // No list = everywhere, even an unknown country.
    const open = setup({ findOne: partner() });
    expect(
      await open.svc.resolveClick('1xbet', { ...ctx, country: null }, NOW),
    ).toBe('https://refpa.example.com/L?tag=abc');
  });

  it('unknown, inactive or out-of-date partners return null (caller falls back)', async () => {
    expect(
      await setup({ findOne: null }).svc.resolveClick('nope', ctx, NOW),
    ).toBeNull();
    expect(
      await setup({
        findOne: partner({ endsAt: new Date('2027-03-01T00:00:00Z') }),
      }).svc.resolveClick('1xbet', ctx, NOW),
    ).toBeNull();
    const bad = setup();
    expect(await bad.svc.resolveClick('../etc', ctx, NOW)).toBeNull();
    expect(bad.partners.findOne).not.toHaveBeenCalled();
  });

  it('refuses a stored URL that is not https (row written outside the API)', async () => {
    const { svc, clicks } = setup({
      findOne: partner({ affiliateUrl: 'javascript:alert(1)' }),
    });
    expect(await svc.resolveClick('1xbet', ctx, NOW)).toBeNull();
    expect(clicks.insert).not.toHaveBeenCalled();
    expect(clicks.query).not.toHaveBeenCalled();
  });

  it('a logging failure never blocks the redirect', async () => {
    const { svc, clicks } = setup({ findOne: partner() });
    clicks.query.mockRejectedValue(new Error('db down'));
    expect(await svc.resolveClick('1xbet', ctx, NOW)).toBe(
      'https://refpa.example.com/L?tag=abc',
    );
  });
});

describe('PromotionsService: views', () => {
  it('dedupes a batch and upserts in one statement joined to real partners', async () => {
    const { svc, stats } = setup();
    const n = await svc.recordViews(
      [
        { partnerId: ID, placement: 'home' },
        { partnerId: ID.toUpperCase(), placement: 'home' },
        { partnerId: ID, placement: 'tip_line' },
        { partnerId: 'not-a-uuid', placement: 'home' },
        { partnerId: ID, placement: 'bogus' },
      ],
      NOW,
    );
    expect(n).toBe(2);
    expect(stats.query).toHaveBeenCalledTimes(1);
    const [sql, params] = stats.query.mock.calls[0];
    // Only placements the partner is assigned to are counted.
    expect(sql).toMatch(
      /JOIN promo_partners p ON p\.id = v\.pid AND v\.placement = ANY\(p\.placements\)/,
    );
    expect(sql).toMatch(/views = promo_daily_stats\.views \+ EXCLUDED\.views/);
    expect(params).toEqual(['2027-03-10', [ID, ID], ['home', 'tip_line']]);
  });

  it('does nothing for an all-invalid batch', async () => {
    const { svc, stats } = setup();
    expect(await svc.recordViews([{ partnerId: 'x', placement: 'home' }])).toBe(
      0,
    );
    expect(stats.query).not.toHaveBeenCalled();
  });
});

describe('PromotionsService: admin', () => {
  it('create validates the URL, derives the slug and appends to the order', async () => {
    const { svc, partners, cache } = setup();
    const out = await svc.create({
      name: 'Melbet Ghana',
      affiliateUrl: 'https://melbet.example.com/?ref=1',
    });
    expect(out.slug).toBe('melbet-ghana');
    expect(out.sortOrder).toBe(5);
    expect(out).not.toHaveProperty('logo');
    expect(partners.save).toHaveBeenCalled();
    expect(cache.del).toHaveBeenCalled();
  });

  it('create refuses non-https URLs even if the DTO were bypassed', async () => {
    const { svc } = setup();
    await expect(
      svc.create({ name: 'X', affiliateUrl: 'javascript:alert(1)' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('create refuses a taken slug and an inverted date window', async () => {
    const taken = setup({ findOne: partner({ id: 'other' }) });
    await expect(
      taken.svc.create({
        name: '1xBet',
        affiliateUrl: 'https://a.example.com',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    const { svc } = setup();
    await expect(
      svc.create({
        name: 'X',
        affiliateUrl: 'https://a.example.com',
        startsAt: '2027-03-10T00:00:00Z',
        endsAt: '2027-03-01T00:00:00Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('logo upload refuses SVG and oversize files and stores a hashed URL for PNG', async () => {
    const { svc, partners } = setup({ findOne: partner() });
    await expect(
      svc.setLogo(ID, {
        buffer: Buffer.from('<svg></svg>'.padEnd(64)),
        size: 64,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.setLogo(ID, { buffer: Buffer.alloc(300 * 1024), size: 300 * 1024 }),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    await expect(svc.setLogo(ID, undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    const png = Buffer.alloc(64);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    png.write('IHDR', 12, 'latin1');
    png.writeUInt32BE(240, 16);
    png.writeUInt32BE(80, 20);
    await svc.setLogo(ID, { buffer: png, size: png.length });
    const patch = partners.update.mock.calls[0][1];
    expect(patch).toMatchObject({
      logoMime: 'image/png',
      logoWidth: 240,
      logoHeight: 80,
      logoBytes: 64,
    });
    expect(patch.logoHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('getLogo requires the current hash', async () => {
    const { svc, qb } = setup();
    qb.getOne.mockResolvedValue(
      partner({
        logo: Buffer.from('x'),
        logoMime: 'image/png',
        logoHash: 'abcdef0123456789',
      }),
    );
    expect(await svc.getLogo(ID, '0000000000000000')).toBeNull();
    expect(await svc.getLogo(ID, 'abcdef0123456789')).toEqual({
      bytes: Buffer.from('x'),
      mime: 'image/png',
    });
    expect(await svc.getLogo('nope', 'abcdef0123456789')).toBeNull();
  });

  it('reorder refuses unknown ids', async () => {
    const { svc } = setup();
    await expect(svc.reorder([ID])).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reorder requires the full id list', async () => {
    const { svc, qb, partners } = setup();
    qb.getCount.mockResolvedValue(1);
    partners.count.mockResolvedValue(3);
    await expect(svc.reorder([ID])).rejects.toThrow(/Send every partner id/);
    expect(partners.query).not.toHaveBeenCalled();
    partners.count.mockResolvedValue(1);
    await svc.reorder([ID]);
    expect(partners.query).toHaveBeenCalledWith(
      expect.stringContaining('WITH ORDINALITY'),
      [[ID]],
    );
  });

  it('stats default to the last 7 days and compute CTR', async () => {
    const { svc, stats } = setup();
    stats.query
      .mockResolvedValueOnce([
        {
          partnerId: ID,
          partnerName: '1xBet',
          placement: 'tip_line',
          views: 200,
          clicks: 9,
          uniqueClicks: 6,
        },
      ])
      .mockResolvedValueOnce([
        { day: '2027-03-10', views: 200, clicks: 9, uniqueClicks: 6 },
      ]);
    const r = await svc.statsReport(undefined, undefined, NOW);
    expect(r.from).toBe('2027-03-04');
    expect(r.to).toBe('2027-03-10');
    // CTR uses unique clicks (6 / 200), not raw clicks (9 / 200).
    expect(r.totals).toEqual({
      views: 200,
      clicks: 9,
      uniqueClicks: 6,
      ctr: 0.03,
    });
    expect(r.rows[0]).toMatchObject({ uniqueClicks: 6, ctr: 0.03 });
    expect(r.daily[0]).toEqual({
      day: '2027-03-10',
      views: 200,
      clicks: 9,
      uniqueClicks: 6,
    });
    await expect(
      svc.statsReport('2027-03-10', '2027-03-01'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.statsReport('2025-01-01', '2027-03-01'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.statsReport('2027-02-30', '2027-03-01'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('settings changes invalidate the cache', async () => {
    const { svc, settingsRepo, cache } = setup();
    await svc.updateSettings({ listRowEnabled: true });
    expect(settingsRepo.save).toHaveBeenCalledWith({
      id: 1,
      listRowEnabled: true,
    });
    expect(cache.del).toHaveBeenCalledWith('promo:v1:settings');
    expect(cache.del).toHaveBeenCalledWith('promo:v1:placement:list_row');
  });
});

describe('PromotionsService: click pruning cron', () => {
  it('deletes old clicks under the advisory lock and releases it', async () => {
    const { svc, clicks, runner } = setup();
    await svc.pruneOldClicks();
    expect(runner.query).toHaveBeenCalledWith(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [LOCK_PROMO_PRUNE],
    );
    expect(clicks.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM promo_clicks'),
      [180],
    );
    expect(runner.query).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1)', [
      LOCK_PROMO_PRUNE,
    ]);
    expect(runner.release).toHaveBeenCalled();
  });

  it('skips the delete when another instance holds the lock', async () => {
    const { svc, clicks, lock, runner } = setup();
    lock.locked = false;
    await svc.pruneOldClicks();
    expect(clicks.query).not.toHaveBeenCalled();
    expect(runner.release).toHaveBeenCalled();
  });
});
