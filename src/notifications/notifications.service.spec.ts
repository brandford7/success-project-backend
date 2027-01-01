import {
  HttpException,
  ServiceUnavailableException,
  BadRequestException,
} from '@nestjs/common';
import {
  NotificationsService,
  MAX_CONSECUTIVE_FAILURES,
} from './notifications.service';
import { PushCryptoService } from './push-crypto.service';
import { copy } from './notification-copy';
import { NotificationType } from './entities/notification-log.entity';
import { DEFAULT_PREFERENCES } from './entities/notification-preferences.entity';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import webpush = require('web-push');

const vapid = webpush.generateVAPIDKeys();
const config: any = {
  vapid: { privateKey: vapid.privateKey },
  pushEncryptionKey: 'e'.repeat(40),
  pushExtraEndpointSuffixes: [],
};
const crypto = new PushCryptoService(config);

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-secret-token';
const KEYS = { p256dh: 'P'.repeat(87), auth: 'A'.repeat(22) };

interface Opts {
  enabled?: boolean;
  prefs?: Record<string, unknown> | null;
  devices?: Array<{ id: string }>;
  claim?: boolean;
  send?: jest.Mock;
  recentTests?: number;
}

function build(o: Opts = {}) {
  const sender: any = {
    enabled: o.enabled ?? true,
    publicKey: o.enabled === false ? null : 'PUBKEY',
    send: o.send ?? jest.fn().mockResolvedValue({ ok: true }),
  };
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource: any = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (/INSERT INTO notification_log/.test(sql))
        return o.claim === false ? [] : [{ id: 'log-1' }];
      if (/count\(\*\)::int AS n FROM notification_log/.test(sql))
        return [{ n: o.recentTests ?? 0 }];
      if (/INSERT INTO push_subscriptions/.test(sql)) return [{ id: 'sub-1' }];
      if (/count\(DISTINCT/.test(sql)) return [{ n: 2 }];
      return [];
    }),
  };
  // the cap/upsert run in a transaction on the same recorded query function
  dataSource.transaction = jest.fn((cb: any) =>
    cb({ query: dataSource.query }),
  );
  const rows = (o.devices ?? [{ id: 'd1' }]).map((d) => ({
    id: d.id,
    endpointEnc: crypto.encrypt(ENDPOINT),
    p256dhEnc: crypto.encrypt(KEYS.p256dh),
    authEnc: crypto.encrypt(KEYS.auth),
  }));
  const subs: any = {
    find: jest.fn().mockResolvedValue(rows),
    update: jest.fn().mockResolvedValue({}),
    delete: jest.fn().mockResolvedValue({}),
    findOneOrFail: jest.fn().mockResolvedValue({
      id: 'sub-1',
      deviceLabel: 'Chrome on Android',
      endpointHost: 'fcm.googleapis.com',
      createdAt: new Date(),
      lastSuccessAt: null,
    }),
  };
  const prefs: any = {
    // a stored row is always complete: overlay the test's overrides on the defaults
    findOne: jest
      .fn()
      .mockResolvedValue(
        o.prefs ? { ...DEFAULT_PREFERENCES, ...o.prefs } : null,
      ),
    upsert: jest.fn().mockResolvedValue({}),
  };
  const service = new NotificationsService(
    subs,
    prefs,
    dataSource,
    sender,
    crypto,
    config,
  );
  return { service, sender, dataSource, subs, prefs, queries };
}

const kickoff = (s: NotificationsService, key = 'k1') =>
  s.notifyUser({
    userId: 'u1',
    type: NotificationType.KICKOFF_REMINDER,
    dedupeKey: key,
    built: copy.kickoffReminder('tip', 'pred'),
  });

describe('disabled mode', () => {
  it('config reports disabled; nothing is sent or queried', async () => {
    const { service, sender, dataSource } = build({ enabled: false });
    expect(service.getConfig()).toEqual({ enabled: false, publicKey: null });
    await expect(kickoff(service)).resolves.toMatchObject({
      status: 'disabled',
    });
    expect(sender.send).not.toHaveBeenCalled();
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('subscribe, test and broadcast answer 503 with a clear message', async () => {
    const { service } = build({ enabled: false });
    await expect(
      service.subscribe('u1', { endpoint: ENDPOINT, keys: KEYS }, undefined),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.sendTest('u1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(
      service.broadcastNewVipTips('a1', 1, undefined),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('preferences still work (plain DB reads/writes)', async () => {
    const { service } = build({ enabled: false });
    await expect(service.getPreferences('u1')).resolves.toMatchObject({
      kickoffReminders: true,
      timezone: 'UTC',
    });
  });
});

describe('subscribe validation + ownership', () => {
  it('rejects a non-allow-listed endpoint before touching the database', async () => {
    const { service, dataSource } = build();
    await expect(
      service.subscribe(
        'u1',
        { endpoint: 'https://evil.example.com/x', keys: KEYS },
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('stores endpoint and keys ENCRYPTED, owned by the caller, and returns only safe fields', async () => {
    const { service, queries } = build();
    const view = await service.subscribe(
      'u1',
      { endpoint: ENDPOINT, keys: KEYS },
      'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36',
    );
    const insert = queries.find((q) =>
      /INSERT INTO push_subscriptions/.test(q.sql),
    )!;
    const flat = JSON.stringify(insert.params);
    expect(insert.params[0]).toBe('u1');
    expect(flat).not.toContain('device-secret-token');
    expect(flat).not.toContain(KEYS.p256dh);
    expect(flat).not.toContain(KEYS.auth);
    expect(insert.params[1]).toBe(crypto.hashEndpoint(ENDPOINT)); // lookup hash
    expect(Object.keys(view).sort()).toEqual([
      'createdAt',
      'deviceLabel',
      'host',
      'id',
      'lastSuccessAt',
    ]);
    expect(JSON.stringify(view)).not.toContain('device-secret-token');
  });

  it('upserts by endpoint (re-subscribe moves/refreshes, never duplicates)', async () => {
    const { service, queries } = build();
    await service.subscribe(
      'u1',
      { endpoint: ENDPOINT, keys: KEYS },
      undefined,
    );
    const insert = queries.find((q) =>
      /INSERT INTO push_subscriptions/.test(q.sql),
    )!;
    expect(insert.sql).toMatch(/ON CONFLICT \("endpointHash"\) DO UPDATE/);
    expect(insert.sql).toMatch(/"revokedAt" = NULL/);
  });

  it('enforces the per-user device cap by keeping the newest 5', async () => {
    const { service, queries } = build();
    await service.subscribe(
      'u1',
      { endpoint: ENDPOINT, keys: KEYS },
      undefined,
    );
    const cap = queries.find((q) =>
      /DELETE FROM push_subscriptions/.test(q.sql),
    )!;
    expect(cap.params).toEqual(['u1', 5]);
    expect(cap.sql).toMatch(/ORDER BY "createdAt" DESC OFFSET/);
  });

  it("unsubscribe only ever targets the CALLER's row (ownership), by endpoint hash", async () => {
    const { service, subs } = build();
    await service.unsubscribe('u1', ENDPOINT);
    expect(subs.delete).toHaveBeenCalledWith({
      userId: 'u1',
      endpointHash: crypto.hashEndpoint(ENDPOINT),
    });
  });
});

describe('gating: preferences, quiet hours, devices', () => {
  it('skips when the category preference is off', async () => {
    const { service, sender } = build({
      prefs: {
        kickoffReminders: false,
        quietHoursEnabled: false,
        timezone: 'UTC',
      },
    });
    await expect(kickoff(service)).resolves.toMatchObject({
      status: 'pref_off',
    });
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('skips during quiet hours and does NOT claim the dedupe key', async () => {
    const h = new Date().getUTCHours();
    const { service, queries, sender } = build({
      prefs: {
        kickoffReminders: true,
        quietHoursEnabled: true,
        quietHoursStart: h,
        quietHoursEnd: (h + 1) % 24,
        timezone: 'UTC',
      },
    });
    await expect(kickoff(service)).resolves.toMatchObject({
      status: 'quiet_hours',
    });
    expect(
      queries.some((q) => /INSERT INTO notification_log/.test(q.sql)),
    ).toBe(false);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('skips (without claiming) when the user has no live device', async () => {
    const { service, queries } = build({
      devices: [],
      prefs: { quietHoursEnabled: false },
    });
    await expect(kickoff(service)).resolves.toMatchObject({
      status: 'no_subscription',
    });
    expect(
      queries.some((q) => /INSERT INTO notification_log/.test(q.sql)),
    ).toBe(false);
  });

  it('test pushes bypass preferences and quiet hours', async () => {
    const h = new Date().getUTCHours();
    const { service, sender } = build({
      prefs: {
        quietHoursEnabled: true,
        quietHoursStart: h,
        quietHoursEnd: (h + 1) % 24,
        timezone: 'UTC',
      },
    });
    const r = await service.sendTest('u1');
    expect(r).toEqual({ devices: 1, delivered: 1 });
    expect(sender.send).toHaveBeenCalled();
  });

  it('each category maps to its own preference flag', async () => {
    for (const [type, flag] of [
      [NotificationType.PREDICTION_SETTLED, 'predictionSettled'],
      [NotificationType.STREAK_AT_RISK, 'streakAtRisk'],
      [NotificationType.VIP_EXPIRING, 'vipExpiry'],
      [NotificationType.VIP_EXPIRED, 'vipExpiry'],
      [NotificationType.NEW_VIP_TIPS, 'newVipTips'],
    ] as const) {
      const { service } = build({
        prefs: { [flag]: false, quietHoursEnabled: false },
      });
      const r = await service.notifyUser({
        userId: 'u',
        type,
        dedupeKey: 'x',
        built: copy.test(),
      });
      expect(r.status).toBe('pref_off');
    }
  });
});

describe('dedupe idempotency', () => {
  it('claims the unique key before sending; a taken key means no push', async () => {
    const { service, sender } = build({
      claim: false,
      prefs: { quietHoursEnabled: false },
    });
    await expect(kickoff(service)).resolves.toMatchObject({
      status: 'duplicate',
      delivered: 0,
    });
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('the claim statement is an atomic upsert that re-opens only bounded FAILED keys', async () => {
    const { service, queries } = build({ prefs: { quietHoursEnabled: false } });
    await kickoff(service, 'kickoff:pred-9');
    const claim = queries.find((q) =>
      /INSERT INTO notification_log/.test(q.sql),
    )!;
    expect(claim.params[2]).toBe('kickoff:pred-9');
    expect(claim.sql).toMatch(/ON CONFLICT \("dedupeKey"\) DO UPDATE/);
    expect(claim.sql).toMatch(
      /status = 'failed' AND notification_log.attempts < \$5/,
    );
    expect(claim.params[4]).toBe(3);
  });

  it('sending the same key twice only pushes once when the second claim conflicts', async () => {
    const { service, sender, dataSource } = build({
      prefs: { quietHoursEnabled: false },
    });
    let first = true;
    const orig = dataSource.query.getMockImplementation();
    dataSource.query.mockImplementation(async (sql: string, p: unknown[]) => {
      if (/INSERT INTO notification_log/.test(sql)) {
        if (first) {
          first = false;
          return [{ id: 'log-1' }];
        }
        return [];
      }
      return orig!(sql, p);
    });
    await kickoff(service, 'same');
    await kickoff(service, 'same');
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it('records the outcome on the log row', async () => {
    const { service, queries } = build({ prefs: { quietHoursEnabled: false } });
    await kickoff(service);
    const upd = queries.find((q) =>
      /UPDATE notification_log SET status/.test(q.sql),
    )!;
    expect(upd.params).toEqual(['log-1', 'sent', 1]);
  });
});

describe('dead-subscription cleanup', () => {
  it('404/410 from the push service revokes the subscription automatically', async () => {
    const send = jest
      .fn()
      .mockResolvedValue({ ok: false, gone: true, status: 410 });
    const { service, subs, queries } = build({
      send,
      prefs: { quietHoursEnabled: false },
    });
    const r = await kickoff(service);
    expect(r).toMatchObject({ status: 'failed', delivered: 0 });
    expect(subs.update).toHaveBeenCalledWith(
      { id: 'd1' },
      { revokedAt: expect.any(Date) },
    );
    expect(
      queries.find((q) => /UPDATE notification_log SET status/.test(q.sql))!
        .params[1],
    ).toBe('failed');
  });

  it('other failures increment failureCount and revoke only at the threshold (in SQL)', async () => {
    const send = jest
      .fn()
      .mockResolvedValue({ ok: false, gone: false, status: 503 });
    const { service, queries } = build({
      send,
      prefs: { quietHoursEnabled: false },
    });
    await kickoff(service);
    const q = queries.find((x) =>
      /"failureCount" = "failureCount" \+ 1/.test(x.sql),
    )!;
    expect(q.sql).toMatch(/CASE WHEN "failureCount" \+ 1 >= \$2 THEN now\(\)/);
    expect(q.params).toEqual(['d1', MAX_CONSECUTIVE_FAILURES]);
  });

  it('a success resets the failure counter and stamps lastSuccessAt', async () => {
    const { service, subs } = build({ prefs: { quietHoursEnabled: false } });
    await kickoff(service);
    expect(subs.update).toHaveBeenCalledWith(
      { id: 'd1' },
      { lastSuccessAt: expect.any(Date), failureCount: 0 },
    );
  });

  it('an undecryptable row is NEVER revoked (key problem, not a dead device) and is reported to the breaker', async () => {
    const { service, subs, sender } = build({
      prefs: { quietHoursEnabled: false },
    });
    subs.find.mockResolvedValue([
      {
        id: 'bad',
        endpointEnc: 'v1.xx.yy.zz',
        p256dhEnc: 'v1.a.b.c',
        authEnc: 'v1.a.b.c',
      },
    ]);
    const spy = jest
      .spyOn(crypto, 'recordDecryptFailure')
      .mockImplementation(() => undefined);
    await expect(kickoff(service)).resolves.toMatchObject({
      status: 'no_subscription',
    });
    expect(subs.update).not.toHaveBeenCalledWith(
      { id: 'bad' },
      expect.anything(),
    );
    expect(spy).toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('credential/payload rejections (400/401/403/413) are NOT counted against the device', async () => {
    for (const status of [400, 401, 403, 413]) {
      const send = jest
        .fn()
        .mockResolvedValue({ ok: false, gone: false, status, rejected: true });
      const { service, queries, subs } = build({
        send,
        prefs: { quietHoursEnabled: false },
      });
      await kickoff(service);
      expect(
        queries.some((q) => /"failureCount" = "failureCount" \+ 1/.test(q.sql)),
      ).toBe(false);
      expect(subs.update).not.toHaveBeenCalledWith(
        { id: 'd1' },
        { revokedAt: expect.any(Date) },
      );
    }
  });

  it('429 (push service rate-limiting us) is not counted either; network errors and 5xx are', async () => {
    const rl = build({
      send: jest
        .fn()
        .mockResolvedValue({ ok: false, gone: false, status: 429 }),
      prefs: { quietHoursEnabled: false },
    });
    await kickoff(rl.service);
    expect(
      rl.queries.some((q) =>
        /"failureCount" = "failureCount" \+ 1/.test(q.sql),
      ),
    ).toBe(false);
    const net = build({
      send: jest.fn().mockResolvedValue({ ok: false, gone: false }),
      prefs: { quietHoursEnabled: false },
    });
    await kickoff(net.service);
    expect(
      net.queries.some((q) =>
        /"failureCount" = "failureCount" \+ 1/.test(q.sql),
      ),
    ).toBe(true);
  });

  it('revocation by repeated failures needs a high threshold (10)', () => {
    expect(MAX_CONSECUTIVE_FAILURES).toBe(10);
  });

  it('while the decryption circuit breaker is open, nothing is sent or revoked (crypto_error)', async () => {
    const { service, sender, subs } = build({
      prefs: { quietHoursEnabled: false },
    });
    const spy = jest.spyOn(crypto, 'tripped', 'get').mockReturnValue(true);
    await expect(kickoff(service)).resolves.toMatchObject({
      status: 'crypto_error',
    });
    expect(sender.send).not.toHaveBeenCalled();
    expect(subs.update).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('test push rate limit', () => {
  it('returns 429 once 3 tests were sent in the last hour (limit lives in the DB, so it holds across instances)', async () => {
    const { service, sender } = build({ recentTests: 3 });
    await expect(service.sendTest('u1')).rejects.toMatchObject({ status: 429 });
    await expect(service.sendTest('u1')).rejects.toBeInstanceOf(HttpException);
    expect(sender.send).not.toHaveBeenCalled();
  });
});

describe('settlement push isolation', () => {
  it('notifyPredictionsSettled never throws, even if every push blows up', async () => {
    const { service } = build();
    jest
      .spyOn(service, 'notifyUser')
      .mockRejectedValue(new Error('push exploded'));
    await expect(
      service.notifyPredictionsSettled([
        {
          userId: 'u1',
          predictionId: 'p1',
          tipId: 't',
          status: 'correct',
          points: 12,
          winStreak: 2,
        },
        {
          userId: 'u2',
          predictionId: 'p2',
          tipId: 't',
          status: 'incorrect',
          points: 0,
          winStreak: 0,
        },
      ]),
    ).resolves.toBeUndefined();
  });

  it('is a no-op when disabled', async () => {
    const { service, dataSource } = build({ enabled: false });
    await service.notifyPredictionsSettled([
      {
        userId: 'u',
        predictionId: 'p',
        tipId: 't',
        status: 'correct',
        points: 1,
        winStreak: 0,
      },
    ]);
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});

describe('VIP expiring (push replaces e-mail)', () => {
  const end = new Date(Date.now() + 2 * 86_400_000);
  it('true when pushed', async () => {
    const { service } = build({ prefs: { quietHoursEnabled: false } });
    await expect(service.notifyVipExpiring('u1', 'sub-1', end)).resolves.toBe(
      true,
    );
  });
  it('true when already pushed for this period (no duplicate e-mail either)', async () => {
    const { service } = build({
      claim: false,
      prefs: { quietHoursEnabled: false },
    });
    await expect(service.notifyVipExpiring('u1', 'sub-1', end)).resolves.toBe(
      true,
    );
  });
  it('false (e-mail fallback) when there is no device, or the user opted out of push', async () => {
    await expect(
      build({
        devices: [],
        prefs: { quietHoursEnabled: false },
      }).service.notifyVipExpiring('u1', 's', end),
    ).resolves.toBe(false);
    await expect(
      build({
        prefs: { vipExpiry: false, quietHoursEnabled: false },
      }).service.notifyVipExpiring('u1', 's', end),
    ).resolves.toBe(false);
  });
  it('false (e-mail fallback) when push is disabled or delivery failed', async () => {
    await expect(
      build({ enabled: false }).service.notifyVipExpiring('u1', 's', end),
    ).resolves.toBe(false);
    const send = jest
      .fn()
      .mockResolvedValue({ ok: false, gone: false, status: 500 });
    await expect(
      build({
        send,
        prefs: { quietHoursEnabled: false },
      }).service.notifyVipExpiring('u1', 's', end),
    ).resolves.toBe(false);
  });
  it('dedupe key is per subscription + period end date', async () => {
    const { service, queries } = build({ prefs: { quietHoursEnabled: false } });
    await service.notifyVipExpiring('u1', 'sub-77', end);
    const claim = queries.find((q) =>
      /INSERT INTO notification_log/.test(q.sql),
    )!;
    expect(claim.params[2]).toBe(
      `vip-expiring:sub-77:${end.toISOString().slice(0, 10)}`,
    );
  });
});

describe('preferences', () => {
  it('merges a partial update over the current values and upserts the full row', async () => {
    const { service, prefs } = build({
      prefs: {
        kickoffReminders: true,
        predictionSettled: true,
        streakAtRisk: true,
        vipExpiry: true,
        newVipTips: true,
        quietHoursEnabled: true,
        quietHoursStart: 22,
        quietHoursEnd: 8,
        timezone: 'UTC',
      },
    });
    const out = await service.updatePreferences('u1', {
      streakAtRisk: false,
      timezone: 'Africa/Accra',
    });
    expect(out).toMatchObject({
      streakAtRisk: false,
      timezone: 'Africa/Accra',
      kickoffReminders: true,
      quietHoursStart: 22,
    });
    expect(prefs.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', streakAtRisk: false }),
      ['userId'],
    );
  });
  it('returns documented defaults when the user never saved any', async () => {
    const { service } = build();
    await expect(service.getPreferences('u1')).resolves.toEqual({
      kickoffReminders: true,
      predictionSettled: true,
      streakAtRisk: true,
      vipExpiry: true,
      newVipTips: true,
      newFreeTips: true,
      quietHoursEnabled: true,
      quietHoursStart: 22,
      quietHoursEnd: 8,
      timezone: 'UTC',
    });
  });
});

describe('payload hygiene', () => {
  it('pushes only the small public payload (no endpoint, no keys) to the sender', async () => {
    const { service, sender } = build({ prefs: { quietHoursEnabled: false } });
    await kickoff(service);
    const [target, payload] = sender.send.mock.calls[0];
    expect(target.endpoint).toBe(ENDPOINT); // decrypted only in memory for the call
    expect(JSON.stringify(payload)).not.toContain(ENDPOINT);
    expect(JSON.stringify(payload)).not.toContain(KEYS.auth);
  });
});

describe('atomic 5-device cap', () => {
  it('runs the upsert and the cap trim in ONE transaction that first locks the user row', async () => {
    const { service, dataSource, queries } = build();
    await service.subscribe(
      'u1',
      { endpoint: ENDPOINT, keys: KEYS },
      undefined,
    );
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    const order = queries
      .map((q) =>
        /FROM users WHERE id = \$1 FOR UPDATE/.test(q.sql)
          ? 'lock'
          : /INSERT INTO push_subscriptions/.test(q.sql)
            ? 'upsert'
            : /DELETE FROM push_subscriptions/.test(q.sql)
              ? 'trim'
              : 'other',
      )
      .filter((x) => x !== 'other');
    expect(order).toEqual(['lock', 'upsert', 'trim']);
  });

  it('new rows are written with the versioned v2 format', async () => {
    const { service, queries } = build();
    await service.subscribe(
      'u1',
      { endpoint: ENDPOINT, keys: KEYS },
      undefined,
    );
    const insert = queries.find((q) =>
      /INSERT INTO push_subscriptions/.test(q.sql),
    )!;
    expect(String(insert.params[2]).startsWith('v2.')).toBe(true);
  });
});

describe('smaller duplicate-push window', () => {
  it('flips the claim to sent as soon as one device accepts, before the final bookkeeping', async () => {
    const { service, queries } = build({ prefs: { quietHoursEnabled: false } });
    await kickoff(service);
    const updates = queries.filter((q) =>
      /UPDATE notification_log SET status/.test(q.sql),
    );
    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(updates[0].params[1]).toBe('sent');
  });

  it('a DB error while recording the outcome does not turn a delivered push into "failed" (no retry => no duplicate)', async () => {
    const { service, dataSource } = build({
      prefs: { quietHoursEnabled: false },
    });
    const orig = dataSource.query.getMockImplementation();
    dataSource.query.mockImplementation(async (sql: string, p: unknown[]) => {
      if (/UPDATE notification_log SET status/.test(sql))
        throw new Error('db blip');
      return orig!(sql, p);
    });
    const r = await kickoff(service);
    expect(r.status).toBe('sent');
    expect(r.delivered).toBe(1);
  });

  it('a stale pending claim is only re-claimable after 60 minutes (not 15)', async () => {
    const { service, queries } = build({ prefs: { quietHoursEnabled: false } });
    await kickoff(service);
    const claim = queries.find((q) =>
      /INSERT INTO notification_log/.test(q.sql),
    )!;
    expect(claim.sql).toMatch(/interval '60 minutes'/);
  });
});
