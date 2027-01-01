import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { withAdvisoryLock } from '../common/advisory-lock';
import { NotificationType } from './entities/notification-log.entity';
import { copy } from './notification-copy';
import {
  NotificationsService,
  VIP_TIPS_AUDIENCE_SQL,
} from './notifications.service';
import { isQuietHours } from './quiet-hours';
import {
  BatchTip,
  DAILY_CAP_PER_KIND,
  DELIVERY_WINDOW_HOURS,
  ReleaseCandidate,
  TipAlertKind,
  VISIBLE_LOOKBACK_HOURS,
  pendingForUser,
  shouldRelease,
  tipAlertDedupeKey,
} from './tip-alerts';

const LOCK_TIP_ALERTS = 72173335; // next to the other notification jobs (...331-334)
const MAX_TIPS_PER_BATCH = 50;
const PAGE = 500;
const MAX_PAGES_PER_TICK = 20;
const CHUNK = 10;

const KINDS: TipAlertKind[] = ['free', 'vip'];
const TYPE: Record<TipAlertKind, NotificationType> = {
  free: NotificationType.NEW_FREE_TIPS,
  vip: NotificationType.NEW_VIP_TIPS,
};
const PREF_COLUMN: Record<TipAlertKind, string> = {
  free: 'newFreeTips',
  vip: 'newVipTips',
};

/** A house tip the public can see right now (the TipsService visibility rules). */
const LIVE_HOUSE_TIP = `t."tipsterId" IS NULL AND t."isVip" = $1
   AND t.status = 'pending' AND t."kickoffTime" > now()
   AND (t."publishAt" IS NULL OR t."publishAt" <= now())`;

interface AudienceRow {
  userId: string;
  since: Date;
  today: number;
  quietHoursEnabled: boolean;
  quietHoursStart: number;
  quietHoursEnd: number;
  timezone: string;
}

export interface TipAlertTickResult {
  released: Record<TipAlertKind, number>;
  sent: Record<TipAlertKind, number>;
  deferred: Record<TipAlertKind, number>;
}

/**
 * Automatic "new tips are up" pushes, free and VIP, built to survive restarts
 * and multiple instances with no in-memory state:
 *
 *  1. RELEASE (collect + group). Every minute, house tips that are publicly
 *     visible (posted now, or a scheduled tip whose publishAt has passed), not
 *     kicked off and not yet batched are "candidates". When the oldest has
 *     been visible for 10 minutes (or one kicks off within 30), all of them go
 *     into ONE tip_alert_batches row. tip_alert_items has "tipId" as its
 *     primary key, so a tip can join a batch once, ever, whoever runs the job.
 *     Tipster tips are excluded: they never enter the public house feed
 *     (TipsService.HOUSE_SQL), only /tipsters pages.
 *  2. FAN OUT. For every user with a live device and the preference on (VIP:
 *     live VIP access by the real entitlement, or admin), tell them about the
 *     tips from batches released since their last alert of that kind, in one
 *     grouped message. Capped at 2 per kind per UTC day. The dedupe key is
 *     (kind, newest batch covered, user) through notification_log, so a
 *     restart or a second instance cannot send it twice.
 *
 * Quiet hours: DEFERRED, not skipped. A user inside quiet hours is simply
 * passed over; once their quiet hours end, the next tick sends one message
 * covering everything released in the last 12 hours that has not kicked off
 * yet (so three overnight batches become one morning alert, not three).
 * The whole job runs under one advisory lock (release, then fan-out).
 */
@Injectable()
export class NotificationTipAlertsService {
  private readonly logger = new Logger(NotificationTipAlertsService.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly dataSource: DataSource,
  ) {}

  @Cron('* * * * *')
  async tick(): Promise<void> {
    if (!this.notifications.enabled) return;
    await withAdvisoryLock(
      this.dataSource,
      LOCK_TIP_ALERTS,
      'new-tip alerts',
      this.logger,
      async () => {
        await this.run(new Date());
      },
    );
  }

  async run(now: Date = new Date()): Promise<TipAlertTickResult> {
    const result: TipAlertTickResult = {
      released: { free: 0, vip: 0 },
      sent: { free: 0, vip: 0 },
      deferred: { free: 0, vip: 0 },
    };
    for (const kind of KINDS) {
      try {
        result.released[kind] = await this.release(kind, now);
        const out = await this.fanOut(kind, now);
        result.sent[kind] = out.sent;
        result.deferred[kind] = out.deferred;
      } catch (error) {
        this.logger.error(
          `New-tip alerts (${kind}) failed`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    if (result.released.free || result.released.vip)
      this.logger.log(
        `New-tip batches released: free ${result.released.free}, vip ${result.released.vip}`,
      );
    if (result.sent.free || result.sent.vip)
      this.logger.log(
        `New-tip alerts sent: free ${result.sent.free}, vip ${result.sent.vip}`,
      );
    return result;
  }

  /** Step 1: close the collection window into one batch. Returns the tips batched. */
  async release(kind: TipAlertKind, now: Date): Promise<number> {
    const candidates = await this.dataSource.query<
      Array<{ id: string } & ReleaseCandidate>
    >(
      `SELECT t.id, COALESCE(t."publishAt", t."createdAt") AS "visibleAt", t."kickoffTime"
         FROM tips t
        WHERE ${LIVE_HOUSE_TIP}
          AND COALESCE(t."publishAt", t."createdAt") > now() - interval '${VISIBLE_LOOKBACK_HOURS} hours'
          AND NOT EXISTS (SELECT 1 FROM tip_alert_items i WHERE i."tipId" = t.id)
        ORDER BY 2, t.id
        LIMIT ${MAX_TIPS_PER_BATCH}`,
      [kind === 'vip'],
    );
    if (!shouldRelease(candidates, now)) return 0;

    const ids = candidates.map((c) => c.id);
    return this.dataSource.transaction(async (m) => {
      const [batch] = await m.query<Array<{ id: string }>>(
        `INSERT INTO tip_alert_batches (kind) VALUES ($1) RETURNING id`,
        [kind],
      );
      // The PK on "tipId" is the claim: tips another instance already batched
      // are skipped, so no tip is ever announced twice.
      const claimed = await m.query<Array<{ tipId: string }>>(
        `INSERT INTO tip_alert_items ("tipId", "batchId")
         SELECT unnest($1::uuid[]), $2
         ON CONFLICT ("tipId") DO NOTHING
         RETURNING "tipId"`,
        [ids, batch.id],
      );
      if (claimed.length === 0) {
        await m.query(`DELETE FROM tip_alert_batches WHERE id = $1`, [
          batch.id,
        ]);
        return 0;
      }
      await m.query(
        `UPDATE tip_alert_batches SET "tipCount" = $2 WHERE id = $1`,
        [batch.id, claimed.length],
      );
      return claimed.length;
    });
  }

  /** Step 2: one grouped push per eligible user. */
  async fanOut(
    kind: TipAlertKind,
    now: Date,
  ): Promise<{ sent: number; deferred: number }> {
    // Tips from recent batches that are STILL worth announcing (visible, not
    // kicked off, not settled, not deleted). Only fixture names leave this
    // query: the pick, odds and reasoning are never selected.
    const tips = await this.dataSource.query<BatchTip[]>(
      `SELECT b.id AS "batchId", b."releasedAt", t.id, t.match, t."kickoffTime"
         FROM tip_alert_batches b
         JOIN tip_alert_items i ON i."batchId" = b.id
         JOIN tips t ON t.id = i."tipId"
        WHERE b.kind = $2
          AND b."releasedAt" > now() - interval '${DELIVERY_WINDOW_HOURS} hours'
          AND ${LIVE_HOUSE_TIP}
        ORDER BY t."kickoffTime", t.id`,
      [kind === 'vip', kind],
    );
    if (tips.length === 0) return { sent: 0, deferred: 0 };
    const newestRelease = new Date(
      Math.max(...tips.map((t) => new Date(t.releasedAt).getTime())),
    );

    let sent = 0;
    let deferred = 0;
    let lastUserId = '00000000-0000-0000-0000-000000000000';
    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      const rows = await this.dataSource.query<AudienceRow[]>(
        audienceSql(kind),
        [TYPE[kind], lastUserId, DAILY_CAP_PER_KIND, newestRelease],
      );
      if (rows.length === 0) break;
      lastUserId = rows[rows.length - 1].userId;

      const due: Array<{
        row: AudienceRow;
        pending: BatchTip[];
        anchor: string;
      }> = [];
      for (const row of rows) {
        if (row.today >= DAILY_CAP_PER_KIND) continue;
        const p = pendingForUser(tips, row.since);
        if (!p) continue;
        // Deferred: picked up again by the first tick after quiet hours end.
        if (isQuietHours(row, now)) {
          deferred++;
          continue;
        }
        due.push({ row, pending: p.tips, anchor: p.anchorBatchId });
      }

      for (let i = 0; i < due.length; i += CHUNK) {
        const results = await Promise.all(
          due.slice(i, i + CHUNK).map(({ row, pending, anchor }) =>
            this.notifications
              .notifyUser({
                userId: row.userId,
                type: TYPE[kind],
                dedupeKey: tipAlertDedupeKey(kind, anchor, row.userId),
                built: copy.newTips(kind, pending),
                meta: { batchId: anchor, tips: pending.length },
              })
              .catch((e: unknown) => {
                this.logger.error(
                  'New-tip alert failed for one user',
                  e instanceof Error ? e.message : String(e),
                );
                return { status: 'failed' as const };
              }),
          ),
        );
        sent += results.filter((r) => r.status === 'sent').length;
      }
      if (rows.length < PAGE) break;
    }
    return { sent, deferred };
  }
}

/**
 * Users with a live device and the preference on (VIP: real VIP access or
 * admin), who are under today's cap and have not yet been told about the
 * newest batch. "since" = the later of their last alert of this kind (sent,
 * in flight, or given up after 3 attempts) and their oldest live device, so
 * a freshly subscribed device is not greeted with old news.
 * Params: $1 log type, $2 keyset cursor, $3 daily cap, $4 newest release.
 */
export function audienceSql(kind: TipAlertKind): string {
  return `SELECT * FROM (
    SELECT u.id AS "userId",
           GREATEST(dev.first, lp.last) AS since,
           COALESCE(lp.today, 0) AS today,
           COALESCE(np."quietHoursEnabled", true) AS "quietHoursEnabled",
           COALESCE(np."quietHoursStart", 22) AS "quietHoursStart",
           COALESCE(np."quietHoursEnd", 8) AS "quietHoursEnd",
           COALESCE(np.timezone, 'UTC') AS timezone
      FROM users u
      JOIN LATERAL (SELECT min(s."createdAt") AS first FROM push_subscriptions s
                     WHERE s."userId" = u.id AND s."revokedAt" IS NULL) dev
        ON dev.first IS NOT NULL
      LEFT JOIN notification_preferences np ON np."userId" = u.id
      LEFT JOIN LATERAL (
        SELECT max(l."createdAt") FILTER (
                 WHERE l.status IN ('sent', 'pending') OR l.attempts >= 3) AS last,
               (count(*) FILTER (
                 WHERE l.status IN ('sent', 'pending')
                   AND l."createdAt" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))::int AS today
          FROM notification_log l
         WHERE l."userId" = u.id AND l.type = $1
           AND l."createdAt" > now() - interval '36 hours'
      ) lp ON true
     WHERE u.id > $2
       AND COALESCE(np."${PREF_COLUMN[kind]}", true)
       ${kind === 'vip' ? `AND ${VIP_TIPS_AUDIENCE_SQL}` : ''}
  ) c
  WHERE c.today < $3 AND c.since < $4
  ORDER BY c."userId"
  LIMIT ${PAGE}`;
}
