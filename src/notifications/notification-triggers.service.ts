import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { withAdvisoryLock } from '../common/advisory-lock';
import { NotificationsService } from './notifications.service';

// Distinct advisory-lock keys (the expiry job uses ...321, leaderboard ...322).
const LOCK_KICKOFF = 72173331;
const LOCK_STREAK = 72173332;
const LOCK_PRUNE = 72173333;
const LOCK_VIP_EXPIRED = 72173334;

const PAGE = 1000;
const MAX_PAGES_PER_TICK = 20;
const CHUNK = 10;
/**
 * Streak nudge window, in UTC hours. Check-in streaks reset at UTC midnight
 * (see GamificationService.checkIn), so the ONE consistent basis is UTC: the
 * nudge goes out 3-6 hours before the actual reset, for everyone. The user's
 * own timezone is used for exactly one thing, quiet hours.
 */
const NUDGE_FROM_UTC_HOUR = 18;
const NUDGE_TO_UTC_HOUR = 21;
const LOG_RETENTION_DAYS = 90;

/** A key that is finished: delivered, or permanently given up after 3 attempts. */
const LOG_DONE = `(l.status = 'sent' OR (l.status = 'failed' AND l.attempts >= 3))`;

/**
 * Time-driven push triggers. Every job:
 *  - exits immediately when push is disabled;
 *  - runs under a Postgres advisory lock, so N API instances ticking together
 *    run it once (same approach as the subscription-expiry cron);
 *  - relies on NotificationsService.notifyUser for idempotency (unique
 *    dedupeKey), preference + quiet-hours gating, and device handling;
 *  - is FAIR: candidate scans are ordered, exclude work that is already done
 *    (so already-notified users do not occupy the batch) and page forward, so
 *    nobody can starve behind a LIMIT.
 */
@Injectable()
export class NotificationTriggersService {
  private readonly logger = new Logger(NotificationTriggersService.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly dataSource: DataSource,
  ) {}

  /** Pending predictions whose kickoff is ~60 minutes away. */
  @Cron('*/5 * * * *')
  async kickoffReminders(): Promise<void> {
    if (!this.notifications.enabled) return;
    await withAdvisoryLock(
      this.dataSource,
      LOCK_KICKOFF,
      'kickoff reminders',
      this.logger,
      async () => {
        await this.runKickoffReminders();
      },
    );
  }

  async runKickoffReminders(): Promise<number> {
    let sent = 0;
    let lastPredictionId = '00000000-0000-0000-0000-000000000000';

    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      // Ordered by predictionId (keyset) and skipping keys already finished, so
      // each tick makes progress through ALL due predictions, not just the
      // first LIMIT rows again.
      const rows = await this.dataSource.query<
        Array<{ predictionId: string; userId: string; tipId: string }>
      >(
        `SELECT p.id AS "predictionId", p."userId", p."tipId"
           FROM predictions p
           JOIN tips t ON t.id = p."tipId"
          WHERE p.status = 'pending' AND p."settledAt" IS NULL
            AND t.status = 'pending'
            AND t."kickoffTime" >  now() + interval '55 minutes'
            AND t."kickoffTime" <= now() + interval '65 minutes'
            AND p.id > $1
            AND EXISTS (SELECT 1 FROM push_subscriptions s
                         WHERE s."userId" = p."userId" AND s."revokedAt" IS NULL)
            AND NOT EXISTS (SELECT 1 FROM notification_log l
                             WHERE l."dedupeKey" = 'kickoff:' || p.id::text
                               AND ${LOG_DONE})
          ORDER BY p.id
          LIMIT ${PAGE}`,
        [lastPredictionId],
      );
      if (rows.length === 0) break;
      lastPredictionId = rows[rows.length - 1].predictionId;

      for (let i = 0; i < rows.length; i += CHUNK) {
        const results = await Promise.all(
          rows
            .slice(i, i + CHUNK)
            .map((r) =>
              this.notifications
                .notifyKickoff(r.userId, r.predictionId, r.tipId)
                .catch(() => ({ status: 'failed' as const })),
            ),
        );
        sent += results.filter((r) => r.status === 'sent').length;
      }
      if (rows.length < PAGE) break;
    }
    if (sent > 0) this.logger.log(`Kickoff reminders sent: ${sent}`);
    return sent;
  }

  /**
   * Nudge for users with a live daily streak who have not checked in today.
   * Both the "at risk" condition (last check-in was UTC-yesterday) and the
   * send window (18:00-20:59 UTC) use the SAME basis the streak itself uses:
   * UTC.
   */
  @Cron('5 * * * *')
  async streakNudges(): Promise<void> {
    if (!this.notifications.enabled) return;
    await withAdvisoryLock(
      this.dataSource,
      LOCK_STREAK,
      'streak nudges',
      this.logger,
      async () => {
        await this.runStreakNudges(new Date());
      },
    );
  }

  async runStreakNudges(now: Date): Promise<number> {
    const hour = now.getUTCHours();
    if (hour < NUDGE_FROM_UTC_HOUR || hour >= NUDGE_TO_UTC_HOUR) return 0;

    const utcDate = now.toISOString().slice(0, 10);
    const yesterday = new Date(now.getTime() - 86_400_000)
      .toISOString()
      .slice(0, 10);

    let sent = 0;
    let lastUserId = '00000000-0000-0000-0000-000000000000';
    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      const rows = await this.dataSource.query<
        Array<{ userId: string; streak: number }>
      >(
        `SELECT g."userId", g."currentLoginStreak" AS streak
           FROM user_game_profiles g
          WHERE g."currentLoginStreak" >= 2
            AND g."lastLoginDate" = $1::date
            AND g."userId" > $2
            AND EXISTS (SELECT 1 FROM push_subscriptions s
                         WHERE s."userId" = g."userId" AND s."revokedAt" IS NULL)
            AND NOT EXISTS (SELECT 1 FROM notification_log l
                             WHERE l."dedupeKey" = 'streak:' || g."userId"::text || ':' || $3::text
                               AND ${LOG_DONE})
          ORDER BY g."userId"
          LIMIT ${PAGE}`,
        [yesterday, lastUserId, utcDate],
      );
      if (rows.length === 0) break;
      lastUserId = rows[rows.length - 1].userId;

      for (let i = 0; i < rows.length; i += CHUNK) {
        const results = await Promise.all(
          rows
            .slice(i, i + CHUNK)
            .map((r) =>
              this.notifications
                .notifyStreakAtRisk(r.userId, r.streak, utcDate)
                .catch(() => ({ status: 'failed' as const })),
            ),
        );
        sent += results.filter((r) => r.status === 'sent').length;
      }
      if (rows.length < PAGE) break;
    }
    if (sent > 0) this.logger.log(`Streak nudges sent: ${sent}`);
    return sent;
  }

  /**
   * "VIP ended" pushes are sent right after the expiry sweep, but quiet hours
   * (or a transient failure) can skip them, and the sweep never runs for that
   * subscription again. This hourly job retries recently-expired
   * subscriptions until the push has gone out, for up to 24 hours. A skipped
   * attempt does not consume the dedupe key, so it simply sends once the
   * quiet window ends.
   */
  @Cron('25 * * * *')
  async retryVipExpired(): Promise<void> {
    if (!this.notifications.enabled) return;
    await withAdvisoryLock(
      this.dataSource,
      LOCK_VIP_EXPIRED,
      'vip-expired retry',
      this.logger,
      async () => {
        await this.runVipExpiredRetry();
      },
    );
  }

  async runVipExpiredRetry(): Promise<number> {
    const rows = await this.dataSource.query<
      Array<{ subscriptionId: string; userId: string }>
    >(
      `SELECT s.id AS "subscriptionId", s."userId"
         FROM subscriptions s
         JOIN users u ON u.id = s."userId"
        WHERE s.status = 'expired'
          AND s."graceEndsAt" > now() - interval '24 hours'
          AND u."isVip" = false
          AND EXISTS (SELECT 1 FROM push_subscriptions p
                       WHERE p."userId" = s."userId" AND p."revokedAt" IS NULL)
          AND NOT EXISTS (SELECT 1 FROM notification_log l
                           WHERE l."dedupeKey" = 'vip-expired:' || s.id::text
                             AND ${LOG_DONE})
        ORDER BY s."graceEndsAt"
        LIMIT ${PAGE}`,
    );

    let sent = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const results = await Promise.all(
        rows
          .slice(i, i + CHUNK)
          .map((r) =>
            this.notifications
              .notifyVipExpired(r.userId, r.subscriptionId)
              .catch(() => ({ status: 'failed' as const })),
          ),
      );
      sent += results.filter((r) => r.status === 'sent').length;
    }
    if (sent > 0) this.logger.log(`VIP-expired pushes (retry) sent: ${sent}`);
    return sent;
  }

  /** Keeps the audit log bounded. */
  @Cron('15 3 * * *')
  async pruneLog(): Promise<void> {
    await withAdvisoryLock(
      this.dataSource,
      LOCK_PRUNE,
      'notification log prune',
      this.logger,
      async () => {
        await this.dataSource.query(
          `DELETE FROM notification_log WHERE "createdAt" < now() - ($1 || ' days')::interval`,
          [String(LOG_RETENTION_DAYS)],
        );
      },
    );
  }
}
