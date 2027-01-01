import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import { AppConfigService } from '../config/app-config.service';
import { PushSubscription } from './entities/push-subscription.entity';
import {
  DEFAULT_PREFERENCES,
  NotificationPreferences,
} from './entities/notification-preferences.entity';
import {
  NotificationStatus,
  NotificationType,
} from './entities/notification-log.entity';
import { PushSenderService } from './push-sender.service';
import { PushCryptoService } from './push-crypto.service';
import { validatePushEndpoint } from './endpoint-policy';
import { isQuietHours } from './quiet-hours';
import { Built, copy } from './notification-copy';
import { vipAccessSql } from '../subscriptions/entitlement';
import {
  PreferencesDto,
  PushSubscriptionViewDto,
  SubscribeDto,
  TestPushResultDto,
  UpdatePreferencesDto,
} from './dto/notifications.dto';

export const MAX_DEVICES_PER_USER = 5;
/** Consecutive NETWORK/5xx failures before a device is revoked (404/410 revoke at once). */
export const MAX_CONSECUTIVE_FAILURES = 10;
export const TEST_PUSHES_PER_HOUR = 3;
const MAX_ATTEMPTS_PER_KEY = 3;
const FAN_OUT_CHUNK = 10;

export type NotifyStatus =
  | 'sent'
  | 'duplicate'
  | 'disabled'
  | 'no_subscription'
  | 'pref_off'
  | 'quiet_hours'
  | 'crypto_error'
  | 'failed';

export interface NotifyResult {
  status: NotifyStatus;
  devices: number;
  delivered: number;
}

export interface NotifyArgs {
  userId: string;
  type: NotificationType;
  dedupeKey: string;
  built: Built;
  /** Skip preference + quiet-hours gating (test pushes only). */
  bypassGating?: boolean;
  meta?: Record<string, unknown>;
}

export interface SettledItem {
  userId: string;
  predictionId: string;
  tipId: string;
  status: 'correct' | 'incorrect' | 'void';
  points: number;
  winStreak: number;
}

const PREF_FLAG: Partial<Record<NotificationType, keyof PreferencesDto>> = {
  [NotificationType.KICKOFF_REMINDER]: 'kickoffReminders',
  [NotificationType.PREDICTION_SETTLED]: 'predictionSettled',
  [NotificationType.STREAK_AT_RISK]: 'streakAtRisk',
  [NotificationType.VIP_EXPIRING]: 'vipExpiry',
  [NotificationType.VIP_EXPIRED]: 'vipExpiry',
  [NotificationType.NEW_VIP_TIPS]: 'newVipTips',
  [NotificationType.NEW_FREE_TIPS]: 'newFreeTips',
};

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(PushSubscription)
    private readonly subs: Repository<PushSubscription>,
    @InjectRepository(NotificationPreferences)
    private readonly prefs: Repository<NotificationPreferences>,
    private readonly dataSource: DataSource,
    private readonly sender: PushSenderService,
    private readonly crypto: PushCryptoService,
    private readonly config: AppConfigService,
  ) {}

  // ===========================================================================
  // Config
  // ===========================================================================

  get enabled(): boolean {
    return this.sender.enabled;
  }

  getConfig(): { enabled: boolean; publicKey: string | null } {
    return { enabled: this.enabled, publicKey: this.sender.publicKey };
  }

  private ensureEnabled(): void {
    if (!this.enabled) {
      throw new ServiceUnavailableException(
        'Push notifications are not enabled on this server',
      );
    }
  }

  // ===========================================================================
  // Subscriptions
  // ===========================================================================

  async subscribe(
    userId: string,
    dto: SubscribeDto,
    userAgent: string | undefined,
  ): Promise<PushSubscriptionViewDto> {
    this.ensureEnabled();

    const { endpoint, host } = validatePushEndpoint(
      dto.endpoint,
      this.config.pushExtraEndpointSuffixes,
    );
    const endpointHash = this.crypto.hashEndpoint(endpoint);
    const label = deviceLabelFromUserAgent(userAgent);

    // One transaction that first locks the USER row, so concurrent subscribes
    // for the same account serialise and the 5-device cap can never be
    // exceeded (even transiently).
    const id = await this.dataSource.transaction(async (m) => {
      await m.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);

      // Upsert by endpoint. If the same browser re-subscribes (or another
      // account signs in on it) the row moves to the caller and becomes "newest".
      const rows = await m.query<Array<{ id: string }>>(
        `INSERT INTO push_subscriptions
           ("userId", "endpointHash", "endpointEnc", "p256dhEnc", "authEnc",
            "endpointHost", "deviceLabel", "failureCount")
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0)
         ON CONFLICT ("endpointHash") DO UPDATE SET
           "userId" = EXCLUDED."userId",
           "endpointEnc" = EXCLUDED."endpointEnc",
           "p256dhEnc" = EXCLUDED."p256dhEnc",
           "authEnc" = EXCLUDED."authEnc",
           "endpointHost" = EXCLUDED."endpointHost",
           "deviceLabel" = EXCLUDED."deviceLabel",
           "failureCount" = 0,
           "revokedAt" = NULL,
           "createdAt" = now()
         RETURNING id`,
        [
          userId,
          endpointHash,
          this.crypto.encrypt(endpoint),
          this.crypto.encrypt(dto.keys.p256dh),
          this.crypto.encrypt(dto.keys.auth),
          host,
          label,
        ],
      );

      // Per-user cap: keep the newest MAX_DEVICES_PER_USER live devices.
      await m.query(
        `DELETE FROM push_subscriptions WHERE id IN (
           SELECT id FROM push_subscriptions
            WHERE "userId" = $1 AND "revokedAt" IS NULL
            ORDER BY "createdAt" DESC OFFSET $2)`,
        [userId, MAX_DEVICES_PER_USER],
      );
      return rows[0].id;
    });

    const saved = await this.subs.findOneOrFail({ where: { id } });
    return toView(saved);
  }

  /** Removes the caller's own subscription for `endpoint`. Idempotent; never reveals other users' rows. */
  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    // Subscribe stores the WHATWG-normalised URL, so normalise here too
    // (host case, default port, percent-encoding) or the hashes would differ.
    let normalised = endpoint;
    try {
      normalised = new URL(endpoint).toString();
    } catch {
      // not a URL: hash as-is (matches nothing, delete stays a no-op)
    }
    const hash = this.crypto.hashEndpoint(normalised);
    await this.subs.delete({ userId, endpointHash: hash });
  }

  async listSubscriptions(userId: string): Promise<PushSubscriptionViewDto[]> {
    const rows = await this.subs
      .createQueryBuilder('s')
      .select([
        's.id',
        's.endpointHost',
        's.deviceLabel',
        's.createdAt',
        's.lastSuccessAt',
      ])
      .where('s."userId" = :userId AND s."revokedAt" IS NULL', { userId })
      .orderBy('s."createdAt"', 'DESC')
      .getMany();
    return rows.map(toView);
  }

  // ===========================================================================
  // Preferences
  // ===========================================================================

  async getPreferences(userId: string): Promise<PreferencesDto> {
    const row = await this.prefs.findOne({ where: { userId } });
    return toPreferencesDto(row);
  }

  async updatePreferences(
    userId: string,
    patch: UpdatePreferencesDto,
  ): Promise<PreferencesDto> {
    const current = await this.getPreferences(userId);
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined),
    );
    const merged = { ...current, ...defined };
    await this.prefs.upsert({ userId, ...merged }, ['userId']);
    return merged;
  }

  private async loadPrefs(userId: string): Promise<PreferencesDto> {
    return this.getPreferences(userId);
  }

  // ===========================================================================
  // Sending
  // ===========================================================================

  /**
   * The one place a user-addressed push is produced.
   *
   * Order matters: gating (preference, quiet hours) and "has a device" are
   * checked BEFORE the dedupe key is claimed, so a push skipped for a
   * retryable reason (quiet hours, no device yet) can still go out on a later
   * tick instead of being burned. Once claimed, the unique key guarantees at
   * most one successful send per key across ticks and across instances.
   */
  async notifyUser(args: NotifyArgs): Promise<NotifyResult> {
    const none = (status: NotifyStatus): NotifyResult => ({
      status,
      devices: 0,
      delivered: 0,
    });
    if (!this.enabled) return none('disabled');
    // Decryption is failing broadly (operator problem): pause instead of churning.
    if (this.crypto.tripped) return none('crypto_error');

    if (!args.bypassGating) {
      const prefs = await this.loadPrefs(args.userId);
      const flag = PREF_FLAG[args.type];
      if (flag && !prefs[flag]) return none('pref_off');
      if (isQuietHours(prefs, new Date())) return none('quiet_hours');
    }

    const devices = await this.liveDevices(args.userId);
    if (devices.length === 0) return none('no_subscription');

    const claimed = await this.claim(args);
    if (!claimed)
      return { status: 'duplicate', devices: devices.length, delivered: 0 };

    let delivered = 0;
    // As soon as ONE device accepts the push, flip the claim to 'sent'. If
    // anything later fails (a DB blip, a crash), the key is already marked
    // sent, so a retry/other instance cannot send a duplicate. Only a crash
    // before the first success leaves it 'pending' (re-claimable after 60 min).
    let early: Promise<void> | undefined;
    try {
      await Promise.all(
        devices.map(async (d) => {
          const ok = await this.deliver(d, args.built);
          if (ok) {
            delivered++;
            early ??= this.setLogStatus(claimed, NotificationStatus.SENT, 1);
          }
        }),
      );
    } catch (error) {
      this.logger.error(
        `Push delivery crashed for ${args.type}`,
        error instanceof Error ? error.message : String(error),
      );
    }
    await early;
    await this.setLogStatus(
      claimed,
      delivered > 0 ? NotificationStatus.SENT : NotificationStatus.FAILED,
      delivered,
    );
    return {
      status: delivered > 0 ? 'sent' : 'failed',
      devices: devices.length,
      delivered,
    };
  }

  /**
   * Records the outcome on the claimed log row. Retried a few times and NEVER
   * throws: the push has already been attempted, so a bookkeeping error must
   * not turn into "failed" (which would invite a duplicate send).
   */
  private async setLogStatus(
    id: string,
    status: NotificationStatus,
    delivered: number,
  ): Promise<void> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await this.dataSource.query(
          `UPDATE notification_log SET status = $2, delivered = $3 WHERE id = $1`,
          [id, status, delivered],
        );
        return;
      } catch (error) {
        if (attempt === 3) {
          this.logger.error(
            `Could not record notification outcome (${status}); the key stays claimed`,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }
  }

  /** Claims the dedupe key. Returns the log id, or null if it was already taken. */
  private async claim(args: NotifyArgs): Promise<string | null> {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `INSERT INTO notification_log ("userId", type, "dedupeKey", status, attempts, meta)
       VALUES ($1, $2, $3, 'pending', 1, $4)
       ON CONFLICT ("dedupeKey") DO UPDATE SET
         status = 'pending', attempts = notification_log.attempts + 1
       WHERE (notification_log.status = 'failed' AND notification_log.attempts < $5)
          OR (notification_log.status = 'pending'
              AND notification_log."createdAt" < now() - interval '60 minutes'
              AND notification_log.attempts < $5)
       RETURNING id`,
      [
        args.userId,
        args.type,
        args.dedupeKey,
        args.meta ? JSON.stringify(args.meta) : null,
        MAX_ATTEMPTS_PER_KEY,
      ],
    );
    return rows[0]?.id ?? null;
  }

  private async liveDevices(
    userId: string,
  ): Promise<
    Array<{ id: string; endpoint: string; p256dh: string; auth: string }>
  > {
    const rows = await this.subs.find({
      where: { userId, revokedAt: IsNull() },
      select: ['id', 'endpointEnc', 'p256dhEnc', 'authEnc'],
    });
    const out: Array<{
      id: string;
      endpoint: string;
      p256dh: string;
      auth: string;
    }> = [];
    for (const r of rows) {
      try {
        out.push({
          id: r.id,
          endpoint: this.crypto.decrypt(r.endpointEnc),
          p256dh: this.crypto.decrypt(r.p256dhEnc),
          auth: this.crypto.decrypt(r.authEnc),
        });
      } catch (e) {
        // NOT revoked: an undecryptable row means a key problem on THIS
        // deployment (wrong/rotated PUSH_ENCRYPTION_KEY or VAPID key), not a
        // dead device. Revoking here would wipe every user on one bad deploy.
        // The circuit breaker logs a clear operator error and, if this is
        // widespread, pauses sending.
        this.crypto.recordDecryptFailure(
          e instanceof Error ? e.message : 'unknown error',
        );
      }
    }
    return out;
  }

  /** Sends to one device and applies the outcome to the subscription row. */
  private async deliver(
    device: { id: string; endpoint: string; p256dh: string; auth: string },
    built: Built,
  ): Promise<boolean> {
    const outcome = await this.sender.send(
      { endpoint: device.endpoint, p256dh: device.p256dh, auth: device.auth },
      built.payload,
      built.options,
    );

    if (outcome.ok) {
      await this.subs.update(
        { id: device.id },
        { lastSuccessAt: new Date(), failureCount: 0 },
      );
      return true;
    }
    if (outcome.gone) {
      // 404/410 from the push service: the subscription no longer exists.
      await this.revoke(device.id);
      return false;
    }
    // 400/401/403/413 mean OUR credentials or payload are wrong (already
    // logged loudly by the sender) and 429 is the push service rate-limiting
    // us: none of those says anything about this device, so they are not
    // counted. Only network errors and 5xx count toward revocation.
    if (outcome.rejected || outcome.status === 429) return false;
    await this.dataSource.query(
      `UPDATE push_subscriptions SET
         "failureCount" = "failureCount" + 1,
         "revokedAt" = CASE WHEN "failureCount" + 1 >= $2 THEN now() ELSE "revokedAt" END
       WHERE id = $1`,
      [device.id, MAX_CONSECUTIVE_FAILURES],
    );
    return false;
  }

  private async revoke(id: string): Promise<void> {
    await this.subs.update({ id }, { revokedAt: new Date() });
  }

  // ===========================================================================
  // Test push
  // ===========================================================================

  async sendTest(userId: string): Promise<TestPushResultDto> {
    this.ensureEnabled();

    // Enforced from the log, so the limit holds across instances.
    const recent = await this.dataSource.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM notification_log
        WHERE "userId" = $1 AND type = 'test' AND "createdAt" > now() - interval '1 hour'`,
      [userId],
    );
    if (recent[0].n >= TEST_PUSHES_PER_HOUR) {
      throw new HttpException(
        'Too many test notifications. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const result = await this.notifyUser({
      userId,
      type: NotificationType.TEST,
      dedupeKey: `test:${userId}:${Date.now()}`,
      built: copy.test(),
      bypassGating: true,
    });
    return { devices: result.devices, delivered: result.delivered };
  }

  // ===========================================================================
  // Trigger helpers (used by triggers service, settlement, expiry, admin)
  // ===========================================================================

  async notifyKickoff(userId: string, predictionId: string, tipId: string) {
    return this.notifyUser({
      userId,
      type: NotificationType.KICKOFF_REMINDER,
      dedupeKey: `kickoff:${predictionId}`,
      built: copy.kickoffReminder(tipId, predictionId),
    });
  }

  async notifyStreakAtRisk(userId: string, streak: number, utcDate: string) {
    return this.notifyUser({
      userId,
      type: NotificationType.STREAK_AT_RISK,
      dedupeKey: `streak:${userId}:${utcDate}`,
      built: copy.streakAtRisk(streak, utcDate),
    });
  }

  /**
   * Returns true when the user has been (or already was) told by push, so the
   * caller can skip the e-mail and save the Resend daily budget. False means
   * "push did not happen: fall back to e-mail".
   */
  async notifyVipExpiring(
    userId: string,
    subscriptionId: string,
    periodEnd: Date,
  ): Promise<boolean> {
    const daysLeft = Math.max(
      1,
      Math.ceil((periodEnd.getTime() - Date.now()) / 86_400_000),
    );
    const result = await this.notifyUser({
      userId,
      type: NotificationType.VIP_EXPIRING,
      dedupeKey: `vip-expiring:${subscriptionId}:${periodEnd.toISOString().slice(0, 10)}`,
      built: copy.vipExpiring(daysLeft, subscriptionId),
    });
    return result.status === 'sent' || result.status === 'duplicate';
  }

  async notifyVipExpired(userId: string, subscriptionId: string) {
    return this.notifyUser({
      userId,
      type: NotificationType.VIP_EXPIRED,
      dedupeKey: `vip-expired:${subscriptionId}`,
      built: copy.vipExpired(subscriptionId),
    });
  }

  /**
   * Called by gamification AFTER the settlement transaction has committed.
   * Never throws: a push problem must not affect settlement.
   */
  async notifyPredictionsSettled(items: SettledItem[]): Promise<void> {
    if (!this.enabled || items.length === 0) return;
    for (let i = 0; i < items.length; i += FAN_OUT_CHUNK) {
      await Promise.all(
        items.slice(i, i + FAN_OUT_CHUNK).map(async (it) => {
          try {
            await this.notifyUser({
              userId: it.userId,
              type: NotificationType.PREDICTION_SETTLED,
              dedupeKey: `settled:${it.predictionId}`,
              built: copy.predictionSettled(it),
            });
          } catch (error) {
            this.logger.error(
              'Settled-prediction push failed',
              error instanceof Error ? error.message : String(error),
            );
          }
        }),
      );
    }
  }

  // ===========================================================================
  // Admin broadcast: new VIP tips
  // ===========================================================================

  async broadcastNewVipTips(
    actorUserId: string,
    count: number | null,
    token: string | undefined,
  ): Promise<{ batchId: string; audience: number }> {
    this.ensureEnabled();

    const batchId =
      token ?? `h${new Date().toISOString().slice(0, 13).replace(/\D/g, '')}`;
    const audience =
      await this.dataSource.query<Array<{ n: number }>>(AUDIENCE_COUNT_SQL);

    this.logger.log(
      `VIP-tips broadcast ${batchId} requested by admin ${actorUserId}: audience ${audience[0].n}`,
    );
    // Fan-out runs in the background through the bounded sender.
    void this.runBroadcast(actorUserId, batchId, count).catch(
      (error: unknown) =>
        this.logger.error(
          `VIP-tips broadcast ${batchId} failed`,
          error instanceof Error ? error.message : String(error),
        ),
    );
    return { batchId, audience: audience[0].n };
  }

  private async runBroadcast(
    actorUserId: string,
    batchId: string,
    count: number | null,
  ): Promise<void> {
    let last = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const page = await this.dataSource.query<
        Array<{
          id: string;
        }>
      >(AUDIENCE_PAGE_SQL, [last]);
      if (page.length === 0) return;
      last = page[page.length - 1].id;

      for (let i = 0; i < page.length; i += FAN_OUT_CHUNK) {
        await Promise.all(
          page.slice(i, i + FAN_OUT_CHUNK).map((u) =>
            this.notifyUser({
              userId: u.id,
              type: NotificationType.NEW_VIP_TIPS,
              dedupeKey: `vip-tips:${batchId}:${u.id}`,
              built: copy.newVipTips(count),
              meta: { actorUserId, batchId },
            }).catch((e: unknown) =>
              this.logger.error(
                'Broadcast push failed for one user',
                e instanceof Error ? e.message : String(e),
              ),
            ),
          ),
        );
      }
    }
  }
}

/**
 * Who may be told about VIP tips: live VIP access by the real entitlement
 * rule (paid or admin-granted, see vipAccessSql), plus admins (who can read
 * VIP tips too, TipsService.canSeeVip). Shared with the automatic alerts.
 */
export const VIP_TIPS_AUDIENCE_SQL = `(${vipAccessSql('u')} OR ${isAdminSql('u')})`;

const AUDIENCE_FROM = `
  FROM users u
  JOIN push_subscriptions s ON s."userId" = u.id AND s."revokedAt" IS NULL
  LEFT JOIN notification_preferences np ON np."userId" = u.id
  WHERE COALESCE(np."newVipTips", true)
    AND ${VIP_TIPS_AUDIENCE_SQL}`;
const AUDIENCE_COUNT_SQL = `SELECT count(DISTINCT u.id)::int AS n ${AUDIENCE_FROM}`;
const AUDIENCE_PAGE_SQL = `SELECT DISTINCT u.id ${AUDIENCE_FROM} AND u.id > $1 ORDER BY u.id LIMIT 500`;

// --- helpers -----------------------------------------------------------------

/** SQL predicate: user alias `u` has the admin role. */
export function isAdminSql(u: string): string {
  return `EXISTS (SELECT 1 FROM user_roles ar JOIN roles rr ON rr.id = ar.role_id
     WHERE ar.user_id = ${u}.id AND rr.name = 'admin')`;
}

function toView(s: PushSubscription): PushSubscriptionViewDto {
  return {
    id: s.id,
    deviceLabel: s.deviceLabel,
    host: s.endpointHost,
    createdAt: s.createdAt,
    lastSuccessAt: s.lastSuccessAt,
  };
}

function toPreferencesDto(row: NotificationPreferences | null): PreferencesDto {
  const r = row ?? DEFAULT_PREFERENCES;
  return {
    kickoffReminders: r.kickoffReminders,
    predictionSettled: r.predictionSettled,
    streakAtRisk: r.streakAtRisk,
    vipExpiry: r.vipExpiry,
    newVipTips: r.newVipTips,
    newFreeTips: r.newFreeTips,
    quietHoursEnabled: r.quietHoursEnabled,
    quietHoursStart: r.quietHoursStart,
    quietHoursEnd: r.quietHoursEnd,
    timezone: r.timezone,
  };
}

/** Short, non-identifying label for the device list. The raw UA is never stored. */
export function deviceLabelFromUserAgent(
  ua: string | undefined,
): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /SamsungBrowser/.test(ua)
        ? 'Samsung Internet'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'Browser';
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  return os ? `${browser} on ${os}` : browser;
}
