import {
  NotificationTipAlertsService,
  audienceSql,
} from './notification-tip-alerts.service';
import {
  COLLECT_WINDOW_MS,
  DAILY_CAP_PER_KIND,
  pendingForUser,
  shouldRelease,
  tipAlertDedupeKey,
} from './tip-alerts';
import { copy, fixtureName } from './notification-copy';
import { NotificationType } from './entities/notification-log.entity';
import { VIP_TIPS_AUDIENCE_SQL } from './notifications.service';
import { hasVipAccess, vipAccessSql } from '../subscriptions/entitlement';

const NOW = new Date('2026-06-10T14:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
const inMin = (min: number) => new Date(NOW.getTime() + min * 60_000);
const uid = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

describe('collection window (debounce)', () => {
  it('keeps collecting until the first tip has been visible for 10 minutes', () => {
    const c = [
      { visibleAt: ago(9), kickoffTime: inMin(300) },
      { visibleAt: ago(1), kickoffTime: inMin(300) },
    ];
    expect(shouldRelease(c, NOW)).toBe(false);
    expect(shouldRelease(c, new Date(NOW.getTime() + 60_000))).toBe(true);
    expect(COLLECT_WINDOW_MS).toBe(10 * 60_000);
  });

  it('releases early when a collected tip kicks off within 30 minutes', () => {
    expect(
      shouldRelease([{ visibleAt: ago(1), kickoffTime: inMin(25) }], NOW),
    ).toBe(true);
    expect(
      shouldRelease([{ visibleAt: ago(1), kickoffTime: inMin(45) }], NOW),
    ).toBe(false);
  });

  it('nothing to release when there are no candidates', () => {
    expect(shouldRelease([], NOW)).toBe(false);
  });
});

describe('what one user is told about', () => {
  const tips = [
    {
      batchId: 'b1',
      releasedAt: ago(120),
      id: 't1',
      match: 'A v B',
      kickoffTime: inMin(200),
    },
    {
      batchId: 'b2',
      releasedAt: ago(30),
      id: 't2',
      match: 'C v D',
      kickoffTime: inMin(60),
    },
    {
      batchId: 'b2',
      releasedAt: ago(30),
      id: 't3',
      match: 'E v F',
      kickoffTime: inMin(90),
    },
  ];

  it('only batches released after their last alert, earliest kickoff first, newest batch as anchor', () => {
    const p = pendingForUser(tips, ago(60))!;
    expect(p.tips.map((t) => t.id)).toEqual(['t2', 't3']);
    expect(p.anchorBatchId).toBe('b2');
  });

  it('merges several missed batches into one message (quiet hours, cap reset)', () => {
    const p = pendingForUser(tips, ago(600))!;
    expect(p.tips.map((t) => t.id)).toEqual(['t2', 't3', 't1']);
    expect(p.anchorBatchId).toBe('b2');
  });

  it('nothing when they were already told about everything', () => {
    expect(pendingForUser(tips, ago(10))).toBeNull();
  });

  it('dedupe key = kind + newest batch + user (stable across restarts)', () => {
    expect(tipAlertDedupeKey('free', 'b2', 'u1')).toBe('tips-free:b2:u1');
    expect(tipAlertDedupeKey('vip', 'b2', 'u1')).not.toBe(
      tipAlertDedupeKey('free', 'b2', 'u1'),
    );
  });
});

describe('grouped copy', () => {
  const t = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `t${i + 1}`,
      match: `Home${i + 1} vs Away${i + 1}`,
    }));

  it('one free tip links straight to it', () => {
    const b = copy.newTips('free', [
      { id: 'abc', match: 'Port Vale vs Fleetwood' },
    ]);
    expect(b.payload).toMatchObject({
      v: 1,
      type: NotificationType.NEW_FREE_TIPS,
      title: 'New free tip',
      body: 'A new free tip is up: Port Vale v Fleetwood.',
      url: '/tips/abc',
      tag: 'new-free-tips',
    });
  });

  it('three tips are listed in one message', () => {
    expect(copy.newTips('free', t(3)).payload.body).toBe(
      '3 new free tips are up: Home1 v Away1, Home2 v Away2 and Home3 v Away3.',
    );
    expect(copy.newTips('free', t(3)).payload.url).toBe('/tips');
  });

  it('more than three: the first three and "and N more"', () => {
    expect(copy.newTips('free', t(5)).payload.body).toBe(
      '5 new free tips are up: Home1 v Away1, Home2 v Away2, Home3 v Away3 and 2 more.',
    );
  });

  it('VIP: fixture names only (public teaser data), never the pick, odds or analysis', () => {
    const secret = [
      {
        id: 'v1',
        match: 'Arsenal vs Chelsea',
        pick: 'Over 2.5 goals',
        odds: 1.85,
        reasoning: 'SECRET ANALYSIS',
      },
      {
        id: 'v2',
        match: 'Lyon vs Nice',
        pick: 'BTTS Yes',
        odds: 1.7,
        reasoning: 'SECRET',
      },
    ];
    const b = copy.newTips('vip', secret);
    const wire = JSON.stringify(b.payload);
    expect(b.payload).toMatchObject({
      type: NotificationType.NEW_VIP_TIPS,
      title: 'New VIP tips',
      body: '2 new VIP tips are up: Arsenal v Chelsea and Lyon v Nice.',
      url: '/tips/vip',
      tag: 'new-vip-tips',
    });
    for (const leak of ['Over 2.5', 'BTTS', '1.85', '1.7', 'SECRET'])
      expect(wire).not.toContain(leak);
  });

  it('a single tip opens that tip, free or VIP; several open the list', () => {
    const one = [{ id: 'x1', match: 'Inverness CT vs Dunfermline' }];
    expect(copy.newTips('vip', one).payload.url).toBe('/tips/x1');
    expect(copy.newTips('free', one).payload.url).toBe('/tips/x1');
  });

  it('honest copy: no guarantees or pressure words, and fits the service-worker limits', () => {
    const all = [
      copy.newTips('free', t(1)),
      copy.newTips('free', t(12)),
      copy.newTips('vip', t(1)),
      copy.newTips('vip', t(4)),
    ];
    for (const b of all) {
      const text = `${b.payload.title} ${b.payload.body}`;
      expect(text).not.toMatch(
        /sure|guarantee|100\s*%|\block\b|risk[- ]free|can't lose|fixed|don't miss|last chance|hurry/i,
      );
      expect(b.payload.title.length).toBeLessThanOrEqual(120);
      expect(b.payload.body.length).toBeLessThanOrEqual(300);
    }
  });

  it('fixture names are cleaned and capped', () => {
    expect(fixtureName('  Port  Vale   vs.  Fleetwood ')).toBe(
      'Port Vale v Fleetwood',
    );
    expect(fixtureName('A\u0000B v C')).toBe('A B v C');
    expect(fixtureName('x'.repeat(100)).length).toBeLessThanOrEqual(60);
  });
});

// ---------------------------------------------------------------------------
// Audiences
// ---------------------------------------------------------------------------

describe('audiences', () => {
  it('VIP audience = the real entitlement rule (subscription row, active or past_due inside grace) or admin', () => {
    const vip = audienceSql('vip');
    expect(vip).toContain(VIP_TIPS_AUDIENCE_SQL);
    expect(VIP_TIPS_AUDIENCE_SQL).toContain(vipAccessSql('u'));
    expect(vipAccessSql('u')).toMatch(/status IN \('active', 'past_due'\)/);
    expect(vipAccessSql('u')).toMatch(
      /COALESCE\(va\."graceEndsAt", va\."currentPeriodEnd"\) > now\(\)/,
    );
    expect(VIP_TIPS_AUDIENCE_SQL).toMatch(/rr\.name = 'admin'/);
    expect(vip).toMatch(/np\."newVipTips"/);
    expect(vip).not.toMatch(/isVip/); // the legacy cache is not the entitlement
  });

  it('the SQL rule agrees with hasVipAccess on the cases it encodes', () => {
    const end = inMin(60 * 24);
    const past = ago(60);
    const s = (
      status: string,
      currentPeriodEnd: Date,
      graceEndsAt: Date | null = null,
    ) =>
      hasVipAccess(
        {
          isVip: false,
          vipExpiresAt: null,
          vipAccess: { status, currentPeriodEnd, graceEndsAt },
        },
        NOW,
      );
    expect(s('active', end)).toBe(true); // paid or admin-granted (both write a row)
    expect(s('past_due', past, end)).toBe(true); // inside grace
    expect(s('past_due', past, past)).toBe(false);
    expect(s('expired', end)).toBe(false);
    // a stale legacy flag without a live subscription is NOT access
    expect(
      hasVipAccess({ isVip: true, vipExpiresAt: end, vipAccess: null }, NOW),
    ).toBe(false);
  });

  it('free audience: every user with a live device and newFreeTips on (no VIP filter)', () => {
    const free = audienceSql('free');
    expect(free).toMatch(/np\."newFreeTips"/);
    expect(free).not.toContain('subscriptions va');
    expect(free).toMatch(/push_subscriptions s/);
    expect(free).toMatch(/s\."revokedAt" IS NULL/);
  });

  it('cap and "already told" are enforced in the query (UTC day, per kind)', () => {
    const free = audienceSql('free');
    expect(free).toMatch(/c\.today < \$3 AND c\.since < \$4/);
    expect(free).toMatch(/date_trunc\('day', now\(\) AT TIME ZONE 'UTC'\)/);
    expect(free).toMatch(/l\.type = \$1/);
  });
});

// ---------------------------------------------------------------------------
// Service (DataSource mocked, routed by SQL)
// ---------------------------------------------------------------------------

interface Fake {
  candidates: Array<{ id: string; visibleAt: Date; kickoffTime: Date }>;
  claimed: string[] | null; // null = claim everything offered
  batchTips: Array<{
    batchId: string;
    releasedAt: Date;
    id: string;
    match: string;
    kickoffTime: Date;
  }>;
  audience: Array<Record<string, unknown>>[];
}

function build(f: Partial<Fake> = {}) {
  const fake: Fake = {
    candidates: [],
    claimed: null,
    batchTips: [],
    audience: [[]],
    ...f,
  };
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let audiencePage = 0;
  const route = async (sql: string, params: unknown[] = []) => {
    queries.push({ sql, params });
    if (sql.includes('AS "visibleAt"')) return fake.candidates;
    if (sql.includes('INSERT INTO tip_alert_batches'))
      return [{ id: 'batch-new' }];
    if (sql.includes('INSERT INTO tip_alert_items'))
      return (fake.claimed ?? (params[0] as string[])).map((tipId) => ({
        tipId,
      }));
    if (sql.includes('FROM tip_alert_batches b')) return fake.batchTips;
    if (sql.includes('FROM users u'))
      return (
        fake.audience[Math.min(audiencePage++, fake.audience.length - 1)] ?? []
      );
    return [];
  };
  const manager = { query: jest.fn(route) };
  const dataSource: any = {
    query: jest.fn(route),
    transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn(manager)),
  };
  const notifications: any = {
    enabled: true,
    notifyUser: jest
      .fn()
      .mockResolvedValue({ status: 'sent', devices: 1, delivered: 1 }),
  };
  return {
    service: new NotificationTipAlertsService(notifications, dataSource),
    notifications,
    dataSource,
    manager,
    queries,
  };
}

const user = (n: number, extra: Record<string, unknown> = {}) => ({
  userId: uid(n),
  since: ago(24 * 60),
  today: 0,
  quietHoursEnabled: false,
  quietHoursStart: 22,
  quietHoursEnd: 8,
  timezone: 'UTC',
  ...extra,
});

describe('release: collect, then ONE batch', () => {
  it('does not batch while the window is open (no transaction)', async () => {
    const { service, dataSource } = build({
      candidates: [{ id: 't1', visibleAt: ago(3), kickoffTime: inMin(300) }],
    });
    await expect(service.release('free', NOW)).resolves.toBe(0);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('batches every candidate once the window closes; only house, visible, upcoming, unbatched tips', async () => {
    const { service, manager, queries } = build({
      candidates: [
        { id: 't1', visibleAt: ago(11), kickoffTime: inMin(300) },
        { id: 't2', visibleAt: ago(4), kickoffTime: inMin(300) },
        { id: 't3', visibleAt: ago(1), kickoffTime: inMin(300) },
      ],
    });
    await expect(service.release('free', NOW)).resolves.toBe(3);
    const sel = queries[0];
    expect(sel.params).toEqual([false]);
    expect(sel.sql).toMatch(/t\."tipsterId" IS NULL/);
    expect(sel.sql).toMatch(
      /t\."publishAt" IS NULL OR t\."publishAt" <= now\(\)/,
    ); // scheduled tips count when live
    expect(sel.sql).toMatch(/t\."kickoffTime" > now\(\)/);
    expect(sel.sql).toMatch(/NOT EXISTS \(SELECT 1 FROM tip_alert_items/);
    const ins = manager.query.mock.calls.find(([s]) =>
      String(s).includes('INSERT INTO tip_alert_items'),
    )!;
    expect(ins[0]).toMatch(/ON CONFLICT \("tipId"\) DO NOTHING/);
    expect(ins[1]).toEqual([['t1', 't2', 't3'], 'batch-new']);
  });

  it('if another instance already batched them, the empty batch is removed', async () => {
    const { service, manager } = build({
      candidates: [{ id: 't1', visibleAt: ago(11), kickoffTime: inMin(300) }],
      claimed: [],
    });
    await expect(service.release('vip', NOW)).resolves.toBe(0);
    expect(
      manager.query.mock.calls.some(([s]) =>
        String(s).includes('DELETE FROM tip_alert_batches'),
      ),
    ).toBe(true);
  });

  it('VIP batches only VIP tips', async () => {
    const { service, queries } = build();
    await service.release('vip', NOW);
    expect(queries[0].params).toEqual([true]);
  });
});

describe('fan-out', () => {
  const batchTips = [
    {
      batchId: 'b1',
      releasedAt: ago(5),
      id: 't1',
      match: 'Port Vale vs Fleetwood',
      kickoffTime: inMin(120),
    },
    {
      batchId: 'b1',
      releasedAt: ago(5),
      id: 't2',
      match: 'Lincoln vs Barnsley',
      kickoffTime: inMin(150),
    },
    {
      batchId: 'b1',
      releasedAt: ago(5),
      id: 't3',
      match: 'Reading vs Wigan',
      kickoffTime: inMin(180),
    },
  ];

  it('does not even look for an audience when nothing is pending', async () => {
    const { service, queries } = build();
    await expect(service.fanOut('free', NOW)).resolves.toEqual({
      sent: 0,
      deferred: 0,
    });
    expect(queries).toHaveLength(1);
  });

  it('sends ONE grouped message per user with a stable dedupe key', async () => {
    const { service, notifications, queries } = build({
      batchTips,
      audience: [[user(1), user(2)]],
    });
    await expect(service.fanOut('free', NOW)).resolves.toEqual({
      sent: 2,
      deferred: 0,
    });
    expect(notifications.notifyUser).toHaveBeenCalledTimes(2);
    const a = notifications.notifyUser.mock.calls[0][0];
    expect(a).toMatchObject({
      userId: uid(1),
      type: NotificationType.NEW_FREE_TIPS,
      dedupeKey: `tips-free:b1:${uid(1)}`,
    });
    expect(a.built.payload.body).toBe(
      '3 new free tips are up: Port Vale v Fleetwood, Lincoln v Barnsley and Reading v Wigan.',
    );
    const aud = queries.find((q) => q.sql.includes('FROM users u'))!;
    expect(aud.params).toEqual([
      NotificationType.NEW_FREE_TIPS,
      '00000000-0000-0000-0000-000000000000',
      DAILY_CAP_PER_KIND,
      ago(5),
    ]);
  });

  it('a restart re-running the same tick reuses the same dedupe keys (notifyUser claims them once)', async () => {
    const one = build({ batchTips, audience: [[user(1)]] });
    const two = build({ batchTips, audience: [[user(1)]] });
    await one.service.fanOut('free', NOW);
    await two.service.fanOut('free', NOW);
    expect(one.notifications.notifyUser.mock.calls[0][0].dedupeKey).toBe(
      two.notifications.notifyUser.mock.calls[0][0].dedupeKey,
    );
  });

  it('daily cap: a user already at 2 today gets nothing', async () => {
    const { service, notifications } = build({
      batchTips,
      audience: [[user(1, { today: 2 }), user(2, { today: 1 })]],
    });
    await service.fanOut('free', NOW);
    expect(notifications.notifyUser).toHaveBeenCalledTimes(1);
    expect(notifications.notifyUser.mock.calls[0][0].userId).toBe(uid(2));
  });

  it('quiet hours: deferred (not sent, key not claimed), then sent once quiet hours end', async () => {
    const quiet = user(1, {
      quietHoursEnabled: true,
      quietHoursStart: 13,
      quietHoursEnd: 15,
    }); // 14:00 UTC = quiet
    const night = build({ batchTips, audience: [[quiet]] });
    await expect(night.service.fanOut('free', NOW)).resolves.toEqual({
      sent: 0,
      deferred: 1,
    });
    expect(night.notifications.notifyUser).not.toHaveBeenCalled();

    const later = new Date('2026-06-10T15:05:00Z');
    const morning = build({ batchTips, audience: [[quiet]] });
    await expect(morning.service.fanOut('free', later)).resolves.toEqual({
      sent: 1,
      deferred: 0,
    });
  });

  it('users already told about the newest batch are skipped', async () => {
    const { service, notifications } = build({
      batchTips,
      audience: [[user(1, { since: ago(1) })]],
    });
    await service.fanOut('free', NOW);
    expect(notifications.notifyUser).not.toHaveBeenCalled();
  });

  it('VIP: VIP type, VIP audience query, and the push never carries the pick', async () => {
    const { service, notifications, queries } = build({
      batchTips,
      audience: [[user(1)]],
    });
    await service.fanOut('vip', NOW);
    const aud = queries.find((q) => q.sql.includes('FROM users u'))!;
    expect(aud.sql).toContain(VIP_TIPS_AUDIENCE_SQL);
    const tipsQuery = queries[0];
    expect(tipsQuery.sql).not.toMatch(/t\.pick|t\.odds|t\.reasoning/);
    const call = notifications.notifyUser.mock.calls[0][0];
    expect(call.type).toBe(NotificationType.NEW_VIP_TIPS);
    expect(call.built.payload.url).toBe('/tips/vip');
  });

  it('one failing user does not stop the others', async () => {
    const { service, notifications } = build({
      batchTips,
      audience: [[user(1), user(2)]],
    });
    notifications.notifyUser.mockRejectedValueOnce(new Error('boom'));
    await expect(service.fanOut('free', NOW)).resolves.toEqual({
      sent: 1,
      deferred: 0,
    });
  });
});

describe('tick', () => {
  it('does nothing when push is disabled', async () => {
    const { service, notifications, dataSource } = build();
    notifications.enabled = false;
    await service.tick();
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('runs free and VIP independently; an error in one does not block the other', async () => {
    const { service, dataSource } = build();
    dataSource.query.mockRejectedValueOnce(new Error('db blip'));
    const r = await service.run(NOW);
    expect(r.released).toEqual({ free: 0, vip: 0 });
    expect(dataSource.query).toHaveBeenCalledTimes(3); // free failed at step 1; vip: candidates + batch tips
  });
});
