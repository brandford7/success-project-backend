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

const tx = () =>
  Object.assign(new Transaction(), {
    id: 'tx-1',
    userId: 'u1',
    planId: 'plan-1',
    gateway: PaymentGateway.PAYSTACK,
    gatewayReference: 'ref-1',
    status: TransactionStatus.PENDING,
    expectedAmountMinor: 50000,
    currency: 'GHS',
    subscriptionId: null,
  });

const facts = {
  gateway: PaymentGateway.PAYSTACK,
  gatewayReference: 'ref-1',
  paidAmountMinor: 50000,
  currency: 'GHS',
};

const live = (over: Partial<Subscription>) =>
  Object.assign(new Subscription(), {
    id: 'sub-live',
    userId: 'u1',
    status: SubscriptionStatus.ACTIVE,
    graceEndsAt: null,
    ...over,
  });

function buildActivation(current: Subscription | null) {
  const subRepo = {
    findOne: jest.fn().mockResolvedValue(current),
    create: jest.fn((x) => Object.assign(new Subscription(), x)),
    save: jest.fn((x) =>
      Promise.resolve(Object.assign(x, { id: x.id ?? 'sub-new' })),
    ),
  };
  const repos = new Map<unknown, unknown>([
    [
      Transaction,
      {
        findOne: jest.fn().mockResolvedValue(tx()),
        update: jest.fn().mockResolvedValue({}),
      },
    ],
    [Subscription, subRepo],
    [
      User,
      {
        update: jest.fn().mockResolvedValue({}),
        findOne: jest.fn().mockResolvedValue({ email: null }),
      },
    ],
    [Plan, { findOneOrFail: jest.fn().mockResolvedValue(plan) }],
    [
      SubscriptionAuditLog,
      { create: jest.fn((x) => x), save: jest.fn().mockResolvedValue({}) },
    ],
  ]);
  const manager = {
    getRepository: (e: unknown) => repos.get(e),
    query: jest.fn().mockResolvedValue([{ id: 'u1' }]),
  };
  const dataSource: any = { transaction: jest.fn((cb: any) => cb(manager)) };
  const service = new SubscriptionsService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    dataSource,
    { sendVipUpgradeEmail: jest.fn() } as any,
  );
  return { service, subRepo, manager };
}

describe('one live subscription per user', () => {
  it('locks the USER row first (serialises first purchases when no row exists to lock)', async () => {
    const { service, manager } = buildActivation(null);
    await service.activateFromPayment(facts);
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringMatching(/FROM users WHERE id = \$1 FOR UPDATE/),
      ['u1'],
    );
  });

  it('reuses the live row instead of inserting a second one, even if it lapsed before the sweep ran', async () => {
    const lapsed = live({
      currentPeriodStart: new Date(Date.now() - 40 * DAY),
      currentPeriodEnd: new Date(Date.now() - 10 * DAY),
      graceEndsAt: new Date(Date.now() - 7 * DAY),
    });
    const { service, subRepo } = buildActivation(lapsed);
    const sub = await service.activateFromPayment(facts);
    expect(subRepo.create).not.toHaveBeenCalled();
    expect(sub.id).toBe('sub-live');
    expect(sub.status).toBe(SubscriptionStatus.ACTIVE);
    expect(
      Math.round((sub.currentPeriodEnd.getTime() - Date.now()) / DAY),
    ).toBe(30); // restarted from now, not stacked on a long-expired end
  });

  it('does not lose grace days: paying while PAST_DUE restarts from now (old behaviour gave 28 days)', async () => {
    const pastDue = live({
      status: SubscriptionStatus.PAST_DUE,
      currentPeriodStart: new Date(Date.now() - 32 * DAY),
      currentPeriodEnd: new Date(Date.now() - 2 * DAY),
      graceEndsAt: new Date(Date.now() + 1 * DAY),
    });
    const { service } = buildActivation(pastDue);
    const sub = await service.activateFromPayment(facts);
    expect(
      Math.round((sub.currentPeriodEnd.getTime() - Date.now()) / DAY),
    ).toBe(30);
    expect(sub.status).toBe(SubscriptionStatus.ACTIVE);
  });

  it('still stacks onto the end while inside the paid period (no days lost)', async () => {
    const end = new Date(Date.now() + 5 * DAY);
    const { service } = buildActivation(
      live({
        currentPeriodStart: new Date(Date.now() - 25 * DAY),
        currentPeriodEnd: end,
      }),
    );
    const sub = await service.activateFromPayment(facts);
    expect(
      Math.round((sub.currentPeriodEnd.getTime() - end.getTime()) / DAY),
    ).toBe(30);
  });
});

describe('expiry sweep vs a user who re-paid (regression: paying customer lost VIP)', () => {
  function sweepSetup(toExpire: Subscription[], newest: Subscription | null) {
    const subRepo = {
      find: jest
        .fn()
        .mockResolvedValueOnce([]) // toGrace
        .mockResolvedValueOnce(toExpire), // toExpire
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      findOne: jest.fn().mockResolvedValue(newest), // best live row
    };
    const userRepo = { update: jest.fn().mockResolvedValue({}) };
    const repos = new Map<unknown, unknown>([
      [Subscription, subRepo],
      [User, userRepo],
      [SubscriptionAuditLog, { create: jest.fn((x) => x), save: jest.fn() }],
    ]);
    const manager = { getRepository: (e: unknown) => repos.get(e) };
    const dataSource: any = { transaction: jest.fn((cb: any) => cb(manager)) };
    const service = new SubscriptionsService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      dataSource,
      {} as any,
    );
    return { service, userRepo, subRepo };
  }

  const oldRow = () =>
    Object.assign(new Subscription(), {
      id: 'old',
      userId: 'u1',
      status: SubscriptionStatus.PAST_DUE,
      currentPeriodEnd: new Date(Date.now() - 10 * DAY),
      graceEndsAt: new Date(Date.now() - 1000),
    });

  it('keeps VIP on, with the NEW end date, when a newer live subscription exists', async () => {
    const newer = Object.assign(new Subscription(), {
      id: 'new',
      userId: 'u1',
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date(Date.now() + 20 * DAY),
      graceEndsAt: new Date(Date.now() + 23 * DAY),
    });
    const { service, userRepo } = sweepSetup([oldRow()], newer);
    const res = await service.sweepExpirations();
    expect(res.expired).toBe(1);
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: 'u1' },
      { isVip: true, vipExpiresAt: newer.currentPeriodEnd },
    );
  });

  it('clears VIP only when the user has no live subscription left', async () => {
    const { service, userRepo } = sweepSetup([oldRow()], null);
    await service.sweepExpirations();
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: 'u1' },
      expect.objectContaining({ isVip: false }),
    );
  });

  it('does not touch a row a concurrent payment already moved (conditional flip)', async () => {
    const { service, subRepo, userRepo } = sweepSetup([oldRow()], null);
    subRepo.update.mockResolvedValue({ affected: 0 });
    const res = await service.sweepExpirations();
    expect(res.expired).toBe(0);
    expect(userRepo.update).not.toHaveBeenCalled();
  });
});
