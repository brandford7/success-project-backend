import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';
import { Plan, PlanInterval } from './entities/plan.entity';
import {
  Subscription,
  SubscriptionStatus,
} from './entities/subscription.entity';
import { Transaction, TransactionStatus } from './entities/transaction.entity';
import { SubscriptionAuditLog } from './entities/subscription-audit-log.entity';
import { User } from '../users/entities/user.entity';
import { PaymentGateway } from '../payments/enums/payment-gateway.enum';

const DAY = 86_400_000;

const plan = Object.assign(new Plan(), {
  id: 'plan-1',
  code: 'monthly',
  name: 'Monthly',
  priceMinor: 50000,
  currency: 'GHS',
  interval: PlanInterval.MONTH,
  intervalCount: 1,
  graceDays: 3,
});

const facts = (over: Record<string, unknown> = {}) => ({
  gateway: PaymentGateway.PAYSTACK,
  gatewayReference: 'ref-1',
  paidAmountMinor: 50000,
  currency: 'GHS',
  ...over,
});

function makeTx(over: Partial<Transaction> = {}): Transaction {
  return Object.assign(new Transaction(), {
    id: 'tx-1',
    userId: 'u1',
    planId: 'plan-1',
    gateway: PaymentGateway.PAYSTACK,
    gatewayReference: 'ref-1',
    status: TransactionStatus.PENDING,
    expectedAmountMinor: 50000,
    currency: 'GHS',
    subscriptionId: null,
    ...over,
  });
}

function build(tx: Transaction | null, currentSub: Subscription | null = null) {
  const txRepo = {
    findOne: jest.fn().mockResolvedValue(tx),
    update: jest.fn().mockResolvedValue({}),
  };
  const subRepo = {
    findOne: jest.fn().mockResolvedValue(currentSub),
    create: jest.fn((x) => Object.assign(new Subscription(), x)),
    save: jest.fn((x) =>
      Promise.resolve(Object.assign(x, { id: x.id ?? 'sub-1' })),
    ),
  };
  const userRepo = {
    update: jest.fn().mockResolvedValue({}),
    findOne: jest.fn().mockResolvedValue({ email: 'u@x.co' }),
  };
  const planRepo = { findOneOrFail: jest.fn().mockResolvedValue(plan) };
  const auditRepo = {
    create: jest.fn((x) => x),
    save: jest.fn().mockResolvedValue({}),
  };
  const repos = new Map<unknown, unknown>([
    [Transaction, txRepo],
    [Subscription, subRepo],
    [User, userRepo],
    [Plan, planRepo],
    [SubscriptionAuditLog, auditRepo],
  ]);
  const manager = {
    getRepository: (e: unknown) => repos.get(e),
    query: jest.fn().mockResolvedValue([{ id: 'u1' }]),
  };
  const dataSource: any = { transaction: jest.fn((cb: any) => cb(manager)) };
  const email: any = {
    sendVipUpgradeEmail: jest.fn().mockResolvedValue(undefined),
  };
  const service = new SubscriptionsService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    dataSource,
    email,
  );
  return { service, txRepo, subRepo, userRepo, auditRepo, email, manager };
}

describe('SubscriptionsService.activateFromPayment', () => {
  it('activates: creates the subscription, marks the ledger SUCCEEDED, syncs the user VIP cache, audits', async () => {
    const { service, txRepo, userRepo, auditRepo, subRepo } = build(makeTx());
    const sub = await service.activateFromPayment(facts());

    expect(sub.status).toBe(SubscriptionStatus.ACTIVE);
    const period =
      sub.currentPeriodEnd.getTime() - sub.currentPeriodStart.getTime();
    expect(Math.round(period / DAY)).toBe(30);

    expect(txRepo.update).toHaveBeenCalledWith(
      { id: 'tx-1' },
      expect.objectContaining({
        status: TransactionStatus.SUCCEEDED,
        paidAmountMinor: 50000,
      }),
    );
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: 'u1' },
      expect.objectContaining({
        isVip: true,
        vipExpiresAt: sub.currentPeriodEnd,
      }),
    );
    expect(auditRepo.save).toHaveBeenCalled();
    expect(subRepo.save).toHaveBeenCalled();
  });

  it('locks the ledger row so concurrent webhook deliveries serialise', async () => {
    const { service, txRepo } = build(makeTx());
    await service.activateFromPayment(facts());
    expect(txRepo.findOne.mock.calls[0][0].lock).toEqual({
      mode: 'pessimistic_write',
    });
    // FOR UPDATE cannot span a LEFT JOIN in Postgres.
    expect(txRepo.findOne.mock.calls[0][0].relations).toBeUndefined();
  });

  it('is idempotent: replaying a SUCCEEDED reference returns the existing subscription and grants nothing', async () => {
    const existing = Object.assign(new Subscription(), { id: 'sub-existing' });
    const { service, txRepo, subRepo, userRepo } = build(
      makeTx({
        status: TransactionStatus.SUCCEEDED,
        subscriptionId: 'sub-existing',
      }),
    );
    subRepo.findOne.mockResolvedValue(existing);

    const result = await service.activateFromPayment(facts());

    expect(result).toBe(existing);
    expect(subRepo.save).not.toHaveBeenCalled();
    expect(userRepo.update).not.toHaveBeenCalled();
    expect(txRepo.update).not.toHaveBeenCalled();
  });

  it('rejects an underpayment and records the transaction as FAILED (never grants VIP)', async () => {
    const { service, txRepo, userRepo, subRepo } = build(makeTx());
    await expect(
      service.activateFromPayment(facts({ paidAmountMinor: 100 })),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(txRepo.update).toHaveBeenCalledWith(
      { id: 'tx-1' },
      expect.objectContaining({ status: TransactionStatus.FAILED }),
    );
    expect(userRepo.update).not.toHaveBeenCalled();
    expect(subRepo.save).not.toHaveBeenCalled();
  });

  it('rejects a currency mismatch even if the number matches', async () => {
    const { service, userRepo } = build(makeTx());
    await expect(
      service.activateFromPayment(facts({ currency: 'USD' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(userRepo.update).not.toHaveBeenCalled();
  });

  it('refuses references that were never initialised through checkout', async () => {
    const { service } = build(null);
    await expect(service.activateFromPayment(facts())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('stacks time onto a still-active subscription instead of overwriting it', async () => {
    const periodEnd = new Date(Date.now() + 10 * DAY);
    const current = Object.assign(new Subscription(), {
      id: 'sub-current',
      userId: 'u1',
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: new Date(Date.now() - 20 * DAY),
      currentPeriodEnd: periodEnd,
      graceEndsAt: new Date(periodEnd.getTime() + 3 * DAY),
    });
    const { service } = build(makeTx(), current);

    const sub = await service.activateFromPayment(facts());

    expect(sub.id).toBe('sub-current');
    expect(
      Math.round((sub.currentPeriodEnd.getTime() - periodEnd.getTime()) / DAY),
    ).toBe(30);
  });
});

describe('Subscription entitlement', () => {
  const sub = (over: Partial<Subscription>) =>
    Object.assign(new Subscription(), over);

  it('is active inside the paid period', () => {
    expect(
      sub({
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: new Date(Date.now() + DAY),
      }).isActiveNow(),
    ).toBe(true);
  });

  it('stays entitled during the grace window while past_due', () => {
    expect(
      sub({
        status: SubscriptionStatus.PAST_DUE,
        currentPeriodEnd: new Date(Date.now() - DAY),
        graceEndsAt: new Date(Date.now() + DAY),
      }).isActiveNow(),
    ).toBe(true);
  });

  it('is not entitled once grace has ended, or if cancelled/expired', () => {
    expect(
      sub({
        status: SubscriptionStatus.PAST_DUE,
        currentPeriodEnd: new Date(Date.now() - 5 * DAY),
        graceEndsAt: new Date(Date.now() - DAY),
      }).isActiveNow(),
    ).toBe(false);
    expect(
      sub({
        status: SubscriptionStatus.EXPIRED,
        currentPeriodEnd: new Date(Date.now() + DAY),
      }).isActiveNow(),
    ).toBe(false);
    expect(
      sub({
        status: SubscriptionStatus.CANCELLED,
        currentPeriodEnd: new Date(Date.now() + DAY),
      }).isActiveNow(),
    ).toBe(false);
  });
});
