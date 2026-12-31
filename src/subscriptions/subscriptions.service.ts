import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  In,
  LessThanOrEqual,
  Repository,
} from 'typeorm';
import { Plan, PlanInterval } from './entities/plan.entity';
import {
  Subscription,
  SubscriptionStatus,
} from './entities/subscription.entity';
import { Transaction, TransactionStatus } from './entities/transaction.entity';
import {
  SubscriptionAuditAction,
  SubscriptionAuditLog,
} from './entities/subscription-audit-log.entity';
import { User } from '../users/entities/user.entity';
import { PaymentGateway } from '../payments/enums/payment-gateway.enum';
import { EmailService } from '../email/email.service';

export interface VerifiedPaymentFacts {
  gateway: PaymentGateway;
  gatewayReference: string;
  /** What the gateway reports as actually paid, in minor units. */
  paidAmountMinor: number;
  currency: string;
  gatewayCustomerId?: string | null;
  gatewayMetadata?: Record<string, unknown> | null;
}

/**
 * Owns plans, subscriptions, the transaction ledger, and the
 * `users.isVip` / `vipExpiresAt` cache those feed.
 *
 * The one method that matters most for safety is {@link activateFromPayment}:
 * every payment gateway funnels through it, and it is where amount
 * re-derivation, idempotency and the user cache update all happen atomically.
 */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectRepository(Subscription)
    private readonly subscriptions: Repository<Subscription>,
    @InjectRepository(Transaction)
    private readonly transactions: Repository<Transaction>,
    @InjectRepository(SubscriptionAuditLog)
    private readonly auditLogs: Repository<SubscriptionAuditLog>,
    private readonly dataSource: DataSource,
    private readonly emailService: EmailService,
  ) {}

  // ===========================================================================
  // Plans (public catalogue)
  // ===========================================================================

  async listActivePlans(): Promise<Plan[]> {
    return this.plans.find({
      where: { isActive: true },
      order: { priceMinor: 'ASC' },
    });
  }

  async getPlanByCode(code: string): Promise<Plan> {
    const plan = await this.plans.findOne({ where: { code, isActive: true } });
    if (!plan) {
      throw new NotFoundException(`Plan "${code}" not found or inactive`);
    }
    return plan;
  }

  async getPlanById(id: string): Promise<Plan> {
    const plan = await this.plans.findOne({ where: { id } });
    if (!plan) throw new NotFoundException('Plan not found');
    return plan;
  }

  // ===========================================================================
  // Checkout — initializing a charge (pre-payment)
  // ===========================================================================

  /**
   * Creates the PENDING ledger row that anchors a checkout attempt.
   *
   * The amount is taken from the server-held {@link Plan}, never from the
   * caller — this is the "never trust client-supplied amounts" control. The
   * payment gateway adapters read `expectedAmountMinor` back off this row to
   * build the charge request, so there is exactly one place prices come from.
   */
  async createPendingTransaction(
    userId: string,
    plan: Plan,
    gateway: PaymentGateway,
    gatewayReference: string,
    expectedAmountMinor: number,
    expectedCurrency: string,
  ): Promise<Transaction> {
    return this.transactions.save(
      this.transactions.create({
        userId,
        planId: plan.id,
        gateway,
        gatewayReference,
        status: TransactionStatus.PENDING,
        // Deliberately the gateway's own fixed-at-checkout figure (which for
        // gateways that settle in a different currency than the plan, e.g.
        // crypto/USD vs a GHS plan, differs from `plan.priceMinor`) —  not
        // recomputed later, so exchange-rate drift between checkout and
        // settlement can't cause a false verification mismatch.
        expectedAmountMinor,
        currency: expectedCurrency,
      }),
    );
  }

  /**
   * A checkout the gateway refused to start (not configured, network error,
   * crypto minimum): kept as a FAILED row with the quoted amount and
   * currency. FAILED rows are never activated.
   */
  async recordFailedCheckout(
    userId: string,
    plan: Plan,
    gateway: PaymentGateway,
    gatewayReference: string,
    amountMinor: number,
    currency: string,
    reason: string,
  ): Promise<Transaction> {
    return this.transactions.save(
      this.transactions.create({
        userId,
        planId: plan.id,
        gateway,
        gatewayReference,
        status: TransactionStatus.FAILED,
        expectedAmountMinor: amountMinor,
        currency,
        gatewayMetadata: { initError: reason.slice(0, 300) },
      }),
    );
  }

  async getSubscriptionById(id: string): Promise<Subscription | null> {
    return this.subscriptions.findOne({ where: { id }, relations: ['plan'] });
  }

  /** Looks up a pending/settled transaction by its gateway reference. */
  async getTransactionByReference(
    gateway: PaymentGateway,
    gatewayReference: string,
  ): Promise<Transaction | null> {
    return this.transactions.findOne({ where: { gateway, gatewayReference } });
  }

  // ===========================================================================
  // Activation — the one path that grants VIP
  // ===========================================================================

  /**
   * Verifies and activates (or renews) a subscription from gateway-reported
   * payment facts. Called from both the `/verify` polling endpoint and
   * webhook handlers, so it has to be safe to call more than once for the
   * same charge — which is exactly the idempotency guarantee it provides.
   *
   * Safety properties:
   *  - **Idempotent.** Keyed on `(gateway, gatewayReference)`, unique in the
   *    ledger. A second call for an already-SUCCEEDED reference is a no-op
   *    that returns the existing subscription rather than re-granting time.
   *  - **Amount-verified.** `paidAmountMinor` must match the plan price that
   *    was fixed at checkout time (`expectedAmountMinor`), not whatever the
   *    gateway or caller claims was intended. A mismatch fails loudly instead
   *    of silently granting access at the wrong price.
   *  - **Atomic.** Ledger update, subscription upsert and the user cache
   *    write happen in one DB transaction with the transaction row locked
   *    `FOR UPDATE`, so two concurrent webhook deliveries for the same
   *    reference cannot both pass the idempotency check and double-grant.
   */
  async activateFromPayment(
    facts: VerifiedPaymentFacts,
  ): Promise<Subscription> {
    const result = await this.dataSource.transaction(async (manager) => {
      const txRepo = manager.getRepository(Transaction);

      const tx = await txRepo.findOne({
        where: {
          gateway: facts.gateway,
          gatewayReference: facts.gatewayReference,
        },
        // Lock the row alone: Postgres refuses FOR UPDATE across a LEFT JOIN,
        // so the plan is loaded separately below.
        loadEagerRelations: false,
        lock: { mode: 'pessimistic_write' },
      });

      if (!tx) {
        throw new NotFoundException(
          `No pending transaction found for ${facts.gateway}:${facts.gatewayReference}. ` +
            `Payments must be initialized through /payments/initialize first.`,
        );
      }

      // Idempotency: already fully processed, return the existing result
      // instead of granting a second period.
      if (tx.status === TransactionStatus.SUCCEEDED) {
        const existing = await manager.getRepository(Subscription).findOne({
          where: { id: tx.subscriptionId ?? '' },
        });
        if (existing) return existing;
        // SUCCEEDED but the subscription row is somehow missing — fall
        // through and repair rather than erroring the caller.
      }

      // Amount re-derivation: the plan price fixed at checkout time is the
      // only number that matters. The gateway's reported paid amount and
      // currency must match it exactly.
      if (
        facts.paidAmountMinor !== tx.expectedAmountMinor ||
        facts.currency.toUpperCase() !== tx.currency.toUpperCase()
      ) {
        await txRepo.update(
          { id: tx.id },
          {
            status: TransactionStatus.FAILED,
            paidAmountMinor: facts.paidAmountMinor,
            // TypeORM's partial-update typing can't express "jsonb column
            // typed as a plain object" cleanly; the runtime behaviour (store
            // the object as JSON) is exactly what's wanted here.
            gatewayMetadata: (facts.gatewayMetadata ?? null) as never,
          },
        );
        // Returned, not thrown: throwing here would roll back the FAILED
        // mark written just above. The error is raised after commit.
        return {
          mismatch:
            `Payment amount mismatch for ${facts.gateway}:${facts.gatewayReference}. ` +
            `Expected ${tx.expectedAmountMinor} ${tx.currency}, gateway reported ` +
            `${facts.paidAmountMinor} ${facts.currency}.`,
        };
      }

      const plan = await manager.getRepository(Plan).findOneOrFail({
        where: { id: tx.planId! },
      });

      const { subscription, wasNew } = await this.upsertActiveSubscription(
        manager,
        tx.userId,
        plan,
        facts.gateway,
        facts.gatewayReference,
        facts.gatewayCustomerId ?? null,
      );

      await txRepo.update(
        { id: tx.id },
        {
          status: TransactionStatus.SUCCEEDED,
          paidAmountMinor: facts.paidAmountMinor,
          subscriptionId: subscription.id,
          gatewayMetadata: (facts.gatewayMetadata ?? null) as never,
          verifiedAt: new Date(),
        },
      );

      await this.writeAudit(manager, {
        userId: tx.userId,
        subscriptionId: subscription.id,
        action: wasNew
          ? SubscriptionAuditAction.GATEWAY_ACTIVATE
          : SubscriptionAuditAction.GATEWAY_RENEW,
        note: `${facts.gateway} ${facts.gatewayReference}`,
      });

      const user = await manager.getRepository(User).findOne({
        where: { id: tx.userId },
      });
      if (user?.email) {
        void this.emailService
          .sendVipUpgradeEmail(user.email, plan.durationDays())
          .catch((error: unknown) =>
            this.logger.error('Failed to send VIP upgrade email', error),
          );
      }

      return subscription;
    });

    if ('mismatch' in result) throw new BadRequestException(result.mismatch);
    return result;
  }

  /**
   * Inserts a new active subscription, or extends the current one if it is
   * still live — mirroring the previous grantVip/extendVip semantics so
   * repeat purchases stack time rather than overwriting it.
   *
   * Must run inside the caller's transaction (receives `manager`) because it
   * also writes the `users.isVip`/`vipExpiresAt` cache, and both writes must
   * commit or roll back together.
   */
  private async upsertActiveSubscription(
    manager: EntityManager,
    userId: string,
    plan: Plan,
    gateway: PaymentGateway,
    gatewayReference: string,
    gatewayCustomerId: string | null,
  ): Promise<{ subscription: Subscription; wasNew: boolean }> {
    const subRepo = manager.getRepository(Subscription);

    // Serialise every writer for this user. Locking only the subscription row
    // is not enough: on a FIRST purchase there is no row to lock, so two
    // concurrent payments could both insert. The user row always exists.
    // (Backed by the partial unique index `uq_subscriptions_one_live_per_user`,
    // which turns any remaining race into a hard error instead of a duplicate.)
    await manager.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
      userId,
    ]);

    const current = await subRepo.findOne({
      where: {
        userId,
        status: In([SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE]),
      },
      order: { currentPeriodEnd: 'DESC' },
      // `plan` is an eager relation; FOR UPDATE can't span the join.
      loadEagerRelations: false,
      lock: { mode: 'pessimistic_write' },
    });

    const durationMs = plan.durationDays() * 24 * 60 * 60 * 1000;
    const now = new Date();
    const graceMs = plan.graceDays * 24 * 60 * 60 * 1000;

    let subscription: Subscription;
    const wasNew = !current;

    if (current) {
      // Reuse the user's single live row (never a second one), even if it has
      // lapsed but the hourly sweep hasn't flipped its status yet.
      //
      // New time starts at max(now, currentPeriodEnd):
      //  - still inside the paid period: stack onto the end (no days lost);
      //  - already past the end (PAST_DUE / grace): start from NOW. Stacking
      //    onto the old end would silently eat the grace days the customer
      //    had already used before paying.
      const base = Math.max(now.getTime(), current.currentPeriodEnd.getTime());
      if (base === now.getTime()) current.currentPeriodStart = now;
      current.currentPeriodEnd = new Date(base + durationMs);
      current.graceEndsAt = new Date(
        current.currentPeriodEnd.getTime() + graceMs,
      );
      current.status = SubscriptionStatus.ACTIVE;
      current.cancelledAt = null;
      current.planId = plan.id;
      current.plan = plan;
      current.gateway = gateway;
      current.gatewayReference = gatewayReference;
      current.gatewayCustomerId =
        gatewayCustomerId ?? current.gatewayCustomerId;
      subscription = await subRepo.save(current);
    } else {
      subscription = await subRepo.save(
        subRepo.create({
          userId,
          planId: plan.id,
          plan,
          status: SubscriptionStatus.ACTIVE,
          currentPeriodStart: now,
          currentPeriodEnd: new Date(now.getTime() + durationMs),
          graceEndsAt: new Date(now.getTime() + durationMs + graceMs),
          autoRenew: false,
          gateway,
          gatewayReference,
          gatewayCustomerId,
        }),
      );
    }

    await this.syncUserVipCache(manager, userId, subscription);
    return { subscription, wasNew };
  }

  /**
   * Writes the denormalised `isVip`/`vipExpiresAt` cache on the user row from
   * the authoritative subscription. Every code path that changes a
   * subscription's active window must call this inside the same transaction
   * — it is the only place that cache is allowed to be written, which is what
   * keeps it from drifting out of sync with the real entitlement.
   */
  private async syncUserVipCache(
    manager: EntityManager,
    userId: string,
    subscription: Subscription | null,
  ): Promise<void> {
    const active = subscription?.isActiveNow() ?? false;
    await manager.getRepository(User).update(
      { id: userId },
      {
        isVip: active,
        vipExpiresAt: active
          ? subscription!.currentPeriodEnd
          : (subscription?.currentPeriodEnd ?? null),
      },
    );
  }

  /** Re-derives the user's VIP cache from their best live subscription. */
  private async recomputeVipCache(
    manager: EntityManager,
    userId: string,
  ): Promise<void> {
    const best = await manager.getRepository(Subscription).findOne({
      where: {
        userId,
        status: In([SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE]),
      },
      order: { currentPeriodEnd: 'DESC' },
      loadEagerRelations: false,
    });
    await this.syncUserVipCache(manager, userId, best);
  }

  // ===========================================================================
  // User-facing lifecycle
  // ===========================================================================

  async getCurrentSubscription(userId: string): Promise<Subscription | null> {
    return this.subscriptions.findOne({
      where: {
        userId,
        status: In([SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE]),
      },
      order: { currentPeriodEnd: 'DESC' },
      relations: ['plan'],
    });
  }

  async listMyTransactions(userId: string, page: number, limit: number) {
    const [data, total] = await this.transactions.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC' },
      relations: ['plan'],
      skip: (page - 1) * limit,
      take: limit,
    });
    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async cancelAutoRenew(userId: string): Promise<Subscription> {
    const sub = await this.getCurrentSubscription(userId);
    if (!sub) throw new NotFoundException('No active subscription found');

    sub.autoRenew = false;
    sub.cancelledAt = new Date();
    const saved = await this.subscriptions.save(sub);

    await this.auditLogs.save(
      this.auditLogs.create({
        userId,
        subscriptionId: sub.id,
        action: SubscriptionAuditAction.USER_CANCEL,
      }),
    );

    return saved;
  }

  async reactivateAutoRenew(userId: string): Promise<Subscription> {
    const sub = await this.getCurrentSubscription(userId);
    if (!sub) throw new NotFoundException('No active subscription found');
    if (!sub.isActiveNow()) {
      throw new ConflictException(
        'Subscription period has already ended; purchase a new plan instead',
      );
    }

    sub.autoRenew = true;
    sub.cancelledAt = null;
    const saved = await this.subscriptions.save(sub);

    await this.auditLogs.save(
      this.auditLogs.create({
        userId,
        subscriptionId: sub.id,
        action: SubscriptionAuditAction.USER_REACTIVATE,
      }),
    );

    return saved;
  }

  // ===========================================================================
  // Admin grant / revoke (with audit trail)
  // ===========================================================================

  async adminGrant(
    actorUserId: string,
    targetUserId: string,
    planId: string,
    note?: string,
  ): Promise<Subscription> {
    const plan = await this.getPlanById(planId);

    return this.dataSource.transaction(async (manager) => {
      const { subscription } = await this.upsertActiveSubscription(
        manager,
        targetUserId,
        plan,
        PaymentGateway.ADMIN,
        `admin_grant_${Date.now()}`,
        null,
      );

      await this.writeAudit(manager, {
        userId: targetUserId,
        subscriptionId: subscription.id,
        action: SubscriptionAuditAction.ADMIN_GRANT,
        actorUserId,
        note: note ?? null,
      });

      return subscription;
    });
  }

  /**
   * Grants or extends VIP by a raw day count rather than a catalogue plan —
   * preserves the admin panel's existing `{ duration, customDays }` request
   * shape (see `GrantVipDto`) while still recording the grant as a proper
   * Subscription + audit-log row instead of flipping `isVip` directly.
   *
   * Backed by an inactive "custom-Nd" Plan (hidden from the public catalogue
   * via `isActive: false`) created on demand, so `upsertActiveSubscription`'s
   * stacking logic — same code path a real payment uses — applies here too.
   */
  async adminGrantDuration(
    actorUserId: string,
    targetUserId: string,
    days: number,
    action: SubscriptionAuditAction,
    note?: string,
  ): Promise<Subscription> {
    if (!Number.isInteger(days) || days <= 0) {
      throw new BadRequestException(`Invalid VIP duration: ${days} days`);
    }

    const code = `custom-${days}d`;
    let plan = await this.plans.findOne({ where: { code } });
    if (!plan) {
      plan = await this.plans.save(
        this.plans.create({
          code,
          name: `${days}-day admin grant`,
          priceMinor: 0,
          currency: 'GHS',
          interval: PlanInterval.DAY,
          intervalCount: days,
          isActive: false,
          features: [],
        }),
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const { subscription } = await this.upsertActiveSubscription(
        manager,
        targetUserId,
        plan,
        PaymentGateway.ADMIN,
        `admin_${action}_${Date.now()}`,
        null,
      );

      await this.writeAudit(manager, {
        userId: targetUserId,
        subscriptionId: subscription.id,
        action,
        actorUserId,
        note: note ?? null,
      });

      return subscription;
    });
  }

  /**
   * Cheap, indexed counts for the admin dashboard. `activeVips` reads the
   * denormalised `users.isVip` cache (a plain indexed boolean column) rather
   * than aggregating the subscriptions table, so this stays O(1) regardless
   * of history size.
   */
  async getVipStats(): Promise<{
    totalVips: number;
    activeVips: number;
    expiredVips: number;
  }> {
    const [totalEverSubscribed, activeVips] = await Promise.all([
      this.subscriptions
        .createQueryBuilder('s')
        .select('COUNT(DISTINCT s.userId)', 'count')
        .getRawOne<{ count: string }>(),
      this.subscriptions.manager
        .getRepository(User)
        .count({ where: { isVip: true } }),
    ]);

    const totalVips = Number(totalEverSubscribed?.count ?? 0);
    return {
      totalVips,
      activeVips,
      expiredVips: Math.max(totalVips - activeVips, 0),
    };
  }

  async adminRevoke(
    actorUserId: string,
    targetUserId: string,
    note?: string,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const subRepo = manager.getRepository(Subscription);
      const current = await subRepo.findOne({
        where: {
          userId: targetUserId,
          status: In([SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE]),
        },
        order: { currentPeriodEnd: 'DESC' },
      });

      if (current) {
        current.status = SubscriptionStatus.CANCELLED;
        current.cancelledAt = new Date();
        current.autoRenew = false;
        await subRepo.save(current);
      }

      await manager
        .getRepository(User)
        .update({ id: targetUserId }, { isVip: false, vipExpiresAt: null });

      await this.writeAudit(manager, {
        userId: targetUserId,
        subscriptionId: current?.id ?? null,
        action: SubscriptionAuditAction.ADMIN_REVOKE,
        actorUserId,
        note: note ?? null,
      });
    });
  }

  async getAuditTrail(userId: string): Promise<SubscriptionAuditLog[]> {
    return this.auditLogs.find({
      where: { userId },
      order: { createdAt: 'DESC' },
      take: 100,
    });
  }

  // ===========================================================================
  // Expiry sweep (used by the cron — see subscription-expiry.service.ts)
  // ===========================================================================

  /**
   * Moves ACTIVE subscriptions whose period has ended into PAST_DUE (grace),
   * and PAST_DUE subscriptions whose grace has ended into EXPIRED, syncing the
   * user cache for each. Processes in bounded batches and advises callers on
   * concurrency via a Postgres advisory lock (see
   * SubscriptionExpiryService) — not itself re-entrant-safe without that.
   */
  async sweepExpirations(
    now: Date = new Date(),
    batchSize = 500,
  ): Promise<{
    movedToPastDue: number;
    expired: number;
  }> {
    const { movedToPastDue, expired } = await this.sweepExpirationsDetailed(
      now,
      batchSize,
    );
    return { movedToPastDue, expired };
  }

  /** Same sweep, also reporting which subscriptions expired (for push notices). */
  async sweepExpirationsDetailed(
    now: Date = new Date(),
    batchSize = 500,
  ): Promise<{
    movedToPastDue: number;
    expired: number;
    expiredSubs: Array<{ userId: string; subscriptionId: string }>;
  }> {
    let movedToPastDue = 0;
    let expired = 0;
    const expiredSubs: Array<{ userId: string; subscriptionId: string }> = [];

    await this.dataSource.transaction(async (manager) => {
      const subRepo = manager.getRepository(Subscription);

      const toGrace = await subRepo.find({
        where: {
          status: SubscriptionStatus.ACTIVE,
          currentPeriodEnd: LessThanOrEqual(now),
        },
        take: batchSize,
      });

      movedToPastDue = 0;
      for (const sub of toGrace) {
        // Conditional flip: if a payment extended this row after we read it,
        // the guard no longer matches and we leave it alone.
        const res = await subRepo.update(
          {
            id: sub.id,
            status: SubscriptionStatus.ACTIVE,
            currentPeriodEnd: LessThanOrEqual(now),
          },
          { status: SubscriptionStatus.PAST_DUE },
        );
        if (!res.affected) continue;
        movedToPastDue++;
        // Still within grace: cache stays "active" via isActiveNow().
        // Recompute from the best live subscription so a newer subscription's
        // end date is never overwritten by this older row.
        await this.recomputeVipCache(manager, sub.userId);
      }

      const toExpire = await subRepo.find({
        where: {
          status: SubscriptionStatus.PAST_DUE,
          graceEndsAt: LessThanOrEqual(now),
        },
        take: batchSize,
      });

      expired = 0;
      for (const sub of toExpire) {
        const res = await subRepo.update(
          {
            id: sub.id,
            status: SubscriptionStatus.PAST_DUE,
            graceEndsAt: LessThanOrEqual(now),
          },
          { status: SubscriptionStatus.EXPIRED },
        );
        if (!res.affected) continue;
        expired++;
        expiredSubs.push({ userId: sub.userId, subscriptionId: sub.id });
        // Recompute rather than clear: the user may already hold a newer
        // subscription (paid after this one lapsed but before the sweep ran).
        await this.recomputeVipCache(manager, sub.userId);
        await this.writeAudit(manager, {
          userId: sub.userId,
          subscriptionId: sub.id,
          action: SubscriptionAuditAction.SYSTEM_EXPIRE,
        });
      }
    });

    return { movedToPastDue, expired, expiredSubs };
  }

  /** Subscriptions expiring within the reminder window and still auto-renewing off. */
  async findExpiringForReminder(withinHours: number): Promise<Subscription[]> {
    const until = new Date(Date.now() + withinHours * 60 * 60 * 1000);
    return this.subscriptions.find({
      where: {
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: LessThanOrEqual(until),
      },
      relations: ['user', 'plan'],
      take: 1000,
    });
  }

  private async writeAudit(
    manager: EntityManager,
    entry: {
      userId: string;
      subscriptionId: string | null;
      action: SubscriptionAuditAction;
      actorUserId?: string | null;
      note?: string | null;
    },
  ): Promise<void> {
    await manager.getRepository(SubscriptionAuditLog).save(
      manager.getRepository(SubscriptionAuditLog).create({
        userId: entry.userId,
        subscriptionId: entry.subscriptionId,
        action: entry.action,
        actorUserId: entry.actorUserId ?? null,
        note: entry.note ?? null,
      }),
    );
  }
}
