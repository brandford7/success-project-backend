import { NotificationTriggersService } from './notification-triggers.service';

type Row = Record<string, unknown>;

function build(pages: Row[][] = [[]], enabled = true) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let i = 0;
  const dataSource: any = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      return pages[Math.min(i++, pages.length - 1)] ?? [];
    }),
  };
  const notifications: any = {
    enabled,
    notifyKickoff: jest.fn().mockResolvedValue({ status: 'sent' }),
    notifyStreakAtRisk: jest.fn().mockResolvedValue({ status: 'sent' }),
    notifyVipExpired: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  return {
    service: new NotificationTriggersService(notifications, dataSource),
    notifications,
    queries,
    dataSource,
  };
}

const id = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const kRows = (from: number, n: number) =>
  Array.from({ length: n }, (_, k) => ({
    predictionId: id(from + k),
    userId: id(900 + k),
    tipId: 't',
  }));

describe('kickoff scan: ordered, fair, keyset-paged', () => {
  it('orders by id, skips finished keys and pages forward from the last id', async () => {
    const { service, queries, notifications } = build([
      kRows(1, 1000),
      kRows(1001, 3),
    ]);
    const sent = await service.runKickoffReminders();
    expect(sent).toBe(1003);
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toMatch(/ORDER BY p\.id/);
    expect(queries[0].sql).toMatch(
      /NOT EXISTS \(SELECT 1 FROM notification_log l/,
    );
    expect(queries[0].sql).toMatch(/l\.status = 'sent'/);
    expect(queries[1].params[0]).toBe(id(1000)); // 2nd page starts after the 1000th row
    expect(notifications.notifyKickoff).toHaveBeenCalledTimes(1003);
  });

  it('stops after a short page (no endless loop) and handles an empty result', async () => {
    const { service, queries } = build([[]]);
    await expect(service.runKickoffReminders()).resolves.toBe(0);
    expect(queries).toHaveLength(1);
  });

  it('a failing push for one user does not stop the batch', async () => {
    const { service, notifications } = build([kRows(1, 3)]);
    notifications.notifyKickoff.mockRejectedValueOnce(new Error('boom'));
    await expect(service.runKickoffReminders()).resolves.toBe(2);
  });

  it('bounds the work per tick (max 20 pages)', async () => {
    const { service, queries } = build([kRows(1, 1000)]); // endlessly full pages
    await service.runKickoffReminders();
    expect(queries.length).toBe(20);
  });
});

describe('streak nudge: ONE consistent timezone basis (UTC)', () => {
  const at = (h: number) =>
    new Date(`2026-06-10T${String(h).padStart(2, '0')}:10:00Z`);

  it.each([0, 6, 12, 17, 21, 23])(
    'does nothing (and does not even query) at %i:10 UTC',
    async (h) => {
      const { service, queries } = build([[{ userId: id(1), streak: 3 }]]);
      await expect(service.runStreakNudges(at(h))).resolves.toBe(0);
      expect(queries).toHaveLength(0);
    },
  );

  it.each([18, 19, 20])('runs in the UTC window (%i:10)', async (h) => {
    const { service, notifications } = build([[{ userId: id(1), streak: 3 }]]);
    await expect(service.runStreakNudges(at(h))).resolves.toBe(1);
    expect(notifications.notifyStreakAtRisk).toHaveBeenCalledWith(
      id(1),
      3,
      '2026-06-10',
    );
  });

  it("uses the UTC calendar day for 'checked in today' and the dedupe date, whatever the user's zone", async () => {
    const { service, queries } = build([[]]);
    await service.runStreakNudges(at(19));
    expect(queries[0].params[0]).toBe('2026-06-09'); // last check-in must be UTC-yesterday
    expect(queries[0].params[2]).toBe('2026-06-10');
    expect(queries[0].sql).not.toMatch(/timezone/i); // no per-user tz in the candidate query
  });

  it('is ordered and keyset paged so a LIMIT cannot starve later users', async () => {
    const rows = Array.from({ length: 1000 }, (_, k) => ({
      userId: id(k + 1),
      streak: 2,
    }));
    const { service, queries } = build([
      rows,
      [{ userId: id(5000), streak: 2 }],
    ]);
    await expect(service.runStreakNudges(at(19))).resolves.toBe(1001);
    expect(queries[0].sql).toMatch(/ORDER BY g\."userId"/);
    expect(queries[1].params[1]).toBe(id(1000));
  });

  it('skips users whose key is already finished (no re-scan of notified users)', async () => {
    const { service, queries } = build([[]]);
    await service.runStreakNudges(at(19));
    expect(queries[0].sql).toMatch(
      /NOT EXISTS \(SELECT 1 FROM notification_log l/,
    );
  });
});

describe('expired-VIP push retry (skipped by quiet hours)', () => {
  it('re-selects recently expired, non-VIP users whose push has not gone out yet', async () => {
    const { service, queries, notifications } = build([
      [{ subscriptionId: 's1', userId: 'u1' }],
    ]);
    await expect(service.runVipExpiredRetry()).resolves.toBe(1);
    expect(notifications.notifyVipExpired).toHaveBeenCalledWith('u1', 's1');
    const sql = queries[0].sql;
    expect(sql).toMatch(/s\.status = 'expired'/);
    expect(sql).toMatch(/interval '24 hours'/);
    expect(sql).toMatch(/u\."isVip" = false/); // never tell a re-subscribed user their VIP ended
    expect(sql).toMatch(/'vip-expired:' \|\| s\.id::text/);
  });

  it('a quiet-hours skip is simply tried again on the next hourly run', async () => {
    const { service, notifications } = build([
      [{ subscriptionId: 's1', userId: 'u1' }],
    ]);
    notifications.notifyVipExpired
      .mockResolvedValueOnce({ status: 'quiet_hours' })
      .mockResolvedValueOnce({ status: 'sent' });
    await expect(service.runVipExpiredRetry()).resolves.toBe(0);
    await expect(service.runVipExpiredRetry()).resolves.toBe(1);
    expect(notifications.notifyVipExpired).toHaveBeenCalledTimes(2);
  });
});

describe('crons are no-ops when push is disabled', () => {
  it('does not take locks or query', async () => {
    const { service, dataSource } = build([[]], false);
    await service.kickoffReminders();
    await service.streakNudges();
    await service.retryVipExpired();
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});
