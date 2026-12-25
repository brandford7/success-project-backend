import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { SubscriptionsService } from './subscriptions.service';
import { EmailService } from '../email/email.service';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * Replaces `src/users/vip-expiry.service.ts`, moved to run against the new
 * subscriptions model.
 *
 * Multi-instance safety: before doing any work, the cron tries to take a
 * Postgres advisory lock. If another instance already holds it, this run
 * exits immediately. Advisory locks are session-scoped and released
 * automatically when the connection closes, so a crashed instance can never
 * leave the lock stuck — the next tick on any instance picks the work back
 * up.
 */
@Injectable()
export class SubscriptionExpiryService {
  private readonly logger = new Logger(SubscriptionExpiryService.name);
  /** Arbitrary but fixed 64-bit key, scoped to this job only. */
  private static readonly ADVISORY_LOCK_KEY = 72173321;

  constructor(
    private readonly subscriptionsService: SubscriptionsService,
    private readonly emailService: EmailService,
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async handleExpirySweep(): Promise<void> {
    await this.withAdvisoryLock('expiry sweep', async () => {
      const { movedToPastDue, expired, expiredSubs } =
        await this.subscriptionsService.sweepExpirationsDetailed();
      if (movedToPastDue || expired) {
        this.logger.log(
          `Expiry sweep: ${movedToPastDue} moved to grace, ${expired} fully expired`,
        );
      }

      // Push "VIP ended" only if the user really has no live subscription
      // left (they may have re-paid before the sweep ran). Push only: no
      // expiry e-mail was ever sent and none is added (saves e-mail budget).
      for (const { userId, subscriptionId } of expiredSubs) {
        try {
          const rows = await this.dataSource.query<Array<{ isVip: boolean }>>(
            'SELECT "isVip" FROM users WHERE id = $1',
            [userId],
          );
          if (rows[0] && !rows[0].isVip) {
            await this.notifications.notifyVipExpired(userId, subscriptionId);
          }
        } catch (error) {
          this.logger.error(
            `VIP-expired push failed for subscription ${subscriptionId}`,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    });
  }

  @Cron(CronExpression.EVERY_DAY_AT_9AM)
  async handleRenewalReminders(): Promise<void> {
    await this.withAdvisoryLock('renewal reminders', async () => {
      const expiring =
        await this.subscriptionsService.findExpiringForReminder(72);
      for (const sub of expiring) {
        // Prefer push: it is free, and when it goes out (or already went out
        // for this period) the e-mail is skipped, so the Resend daily budget
        // is spent only on users who cannot be reached by push.
        const pushed = await this.notifications
          .notifyVipExpiring(sub.userId, sub.id, sub.currentPeriodEnd)
          .catch(() => false);
        if (pushed) continue;

        if (!sub.user?.email) continue;
        try {
          await this.emailService.sendSubscriptionRenewalReminder(
            sub.user.email,
            sub.plan?.name ?? 'VIP',
            sub.currentPeriodEnd,
          );
        } catch (error) {
          this.logger.error(
            `Failed to send renewal reminder for subscription ${sub.id}`,
            error,
          );
        }
      }
      if (expiring.length) {
        this.logger.log(`Sent ${expiring.length} renewal reminder(s)`);
      }
    });
  }

  /** Manual trigger, used by the admin endpoint and tests. */
  async manualExpiryCheck(): Promise<{
    movedToPastDue: number;
    expired: number;
  }> {
    return this.subscriptionsService.sweepExpirations();
  }

  private async withAdvisoryLock(
    label: string,
    work: () => Promise<void>,
  ): Promise<void> {
    const connection = this.dataSource.createQueryRunner();
    await connection.connect();
    try {
      const result = (await connection.query(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [SubscriptionExpiryService.ADVISORY_LOCK_KEY],
      )) as Array<{ locked: boolean }>;
      const locked = Boolean(result[0]?.locked);
      if (!locked) {
        this.logger.debug(`Skipping ${label}: another instance holds the lock`);
        return;
      }

      try {
        await work();
      } catch (error) {
        this.logger.error(`Error during ${label}`, error);
      }
    } finally {
      try {
        await connection.query('SELECT pg_advisory_unlock($1)', [
          SubscriptionExpiryService.ADVISORY_LOCK_KEY,
        ]);
      } catch {
        // Connection is about to be released either way.
      }
      await connection.release();
    }
  }
}
