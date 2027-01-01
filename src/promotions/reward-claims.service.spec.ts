import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  normaliseAccountId,
  RewardClaimsService,
} from './reward-claims.service';
import { RewardClaim } from './entities/reward-claim.entity';
import { CreateRewardClaimDto, RejectRewardClaimDto } from './booking.dto';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { Plan, PlanInterval } from '../subscriptions/entities/plan.entity';
import {
  Subscription,
  SubscriptionStatus,
} from '../subscriptions/entities/subscription.entity';
import {
  SubscriptionAuditAction,
  SubscriptionAuditLog,
} from '../subscriptions/entities/subscription-audit-log.entity';
import { User } from '../users/entities/user.entity';

const DAY = 86_400_000;
const P1 = '11111111-1111-4111-8111-111111111111';
const U1 = '99999999-9999-4999-8999-999999999999';
const ADMIN = '88888888-8888-4888-8888-888888888888';
const C1 = '77777777-7777-4777-8777-777777777777';

function claim(over: Partial<RewardClaim> = {}): RewardClaim {
  return Object.assign(new RewardClaim(), {
    id: C1,
    userId: U1,
    partnerId: P1,
    accountId: '123456789',
    note: null,
    status: 'pending',
    reviewedBy: null,
    reviewedAt: null,
    reviewNote: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    partner: { id: P1, name: '1xBet' },
    user: {
      id: U1,
      email: 'member@example.com',
      phoneNumber: null,
      vipExpiresAt: null,
    },
    ...over,
  });
}

function setup(
  opts: {
    mine?: RewardClaim[];
    accountTaken?: number;
    approvedCount?: number;
    found?: RewardClaim | null;
    user?: Partial<User>;
    subscriptions?: any;
  } = {},
) {
  const qb: any = {
    where: jest.fn(() => qb),
    andWhere: jest.fn(() => qb),
    getCount: jest.fn().mockResolvedValue(opts.accountTaken ?? 0),
  };
  const claims: any = {
    find: jest.fn().mockResolvedValue(opts.mine ?? []),
    findOne: jest
      .fn()
      .mockResolvedValue(opts.found === undefined ? claim() : opts.found),
    count: jest.fn().mockResolvedValue(opts.approvedCount ?? 0),
    createQueryBuilder: jest.fn(() => qb),
    create: jest.fn((x) => Object.assign(new RewardClaim(), x)),
    save: jest.fn((x) =>
      Promise.resolve({
        id: C1,
        createdAt: new Date(),
        reviewedAt: null,
        ...x,
      }),
    ),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const partners: any = {
    findOne: jest
      .fn()
      .mockResolvedValue({ id: P1, name: '1xBet', active: true }),
  };
  const users: any = {
    findOne: jest.fn().mockResolvedValue({
      id: U1,
      email: 'member@example.com',
      isVip: false,
      vipExpiresAt: null,
      ...opts.user,
    }),
  };
  const subscriptions =
    opts.subscriptions ??
    ({
      adminGrantDuration: jest.fn().mockResolvedValue({
        currentPeriodEnd: new Date(Date.now() + 7 * DAY),
      }),
    } as any);
  const email: any = {
    sendRewardApprovedEmail: jest.fn().mockResolvedValue(undefined),
    sendRewardRejectedEmail: jest.fn().mockResolvedValue(undefined),
  };
  const svc = new RewardClaimsService(
    claims,
    partners,
    users,
    subscriptions,
    email,
  );
  return { svc, claims, partners, users, subscriptions, email };
}

describe('RewardClaimsService.submit: one reward per member, one account per partner', () => {
  const body = { partnerId: P1, accountId: ' 1234 5678 ', note: '' } as any;

  it('saves a pending claim with the account ID normalised', async () => {
    const { svc, claims } = setup();
    const out = await svc.submit({ id: U1 }, body);
    expect(claims.save.mock.calls[0][0]).toMatchObject({
      userId: U1,
      partnerId: P1,
      accountId: '12345678',
      status: 'pending',
      note: null,
    });
    expect(out.status).toBe('pending');
  });

  it('refuses a member who already received the reward', async () => {
    const { svc } = setup({ mine: [claim({ status: 'approved' })] });
    await expect(svc.submit({ id: U1 }, body)).rejects.toThrow(
      /one per member/,
    );
  });

  it('refuses a second request while one is waiting', async () => {
    const { svc } = setup({ mine: [claim()] });
    await expect(svc.submit({ id: U1 }, body)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('allows a new request after a rejection', async () => {
    const { svc } = setup({ mine: [claim({ status: 'rejected' })] });
    await expect(svc.submit({ id: U1 }, body)).resolves.toMatchObject({
      status: 'pending',
    });
  });

  it('refuses an account ID already sent for that bookmaker', async () => {
    const { svc } = setup({ accountTaken: 1 });
    await expect(svc.submit({ id: U1 }, body)).rejects.toThrow(
      /already been sent/,
    );
  });

  it('maps a unique-index race to 409', async () => {
    const { svc, claims } = setup();
    claims.save.mockRejectedValue(
      Object.assign(new Error('dup'), { code: '23505' }),
    );
    await expect(svc.submit({ id: U1 }, body)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses an unknown or switched-off bookmaker and a bad account ID', async () => {
    const off = setup();
    off.partners.findOne.mockResolvedValue({
      id: P1,
      name: 'X',
      active: false,
    });
    await expect(off.svc.submit({ id: U1 }, body)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      setup().svc.submit({ id: U1 }, { ...body, accountId: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('DTO: account ID and note lengths are limited', () => {
    const errs = (o: object) =>
      validateSync(plainToInstance(CreateRewardClaimDto, o)).map(
        (e) => e.property,
      );
    expect(errs({ partnerId: P1, accountId: '123456' })).toEqual([]);
    expect(errs({ partnerId: P1, accountId: 'A'.repeat(41) })).toContain(
      'accountId',
    );
    expect(errs({ partnerId: P1, accountId: '12<b>34' })).toContain(
      'accountId',
    );
    expect(
      errs({ partnerId: P1, accountId: '123456', note: 'n'.repeat(301) }),
    ).toContain('note');
    expect(errs({ partnerId: 'nope', accountId: '123456' })).toContain(
      'partnerId',
    );
  });

  it('normaliseAccountId upper-cases and strips spaces', () => {
    expect(normaliseAccountId(' ab 12-3 ')).toBe('AB12-3');
    expect(normaliseAccountId('ab')).toBeNull();
  });
});

describe('RewardClaimsService.approve', () => {
  it('grants exactly 7 days through the audited admin grant and emails the member', async () => {
    const { svc, subscriptions, claims, email } = setup();
    const out = await svc.approve(ADMIN, C1);
    expect(claims.update).toHaveBeenCalledWith(
      { id: C1, status: 'pending' },
      expect.objectContaining({ status: 'approved', reviewedBy: ADMIN }),
    );
    expect(subscriptions.adminGrantDuration).toHaveBeenCalledWith(
      ADMIN,
      U1,
      7,
      SubscriptionAuditAction.ADMIN_GRANT,
      expect.stringContaining('Sign-up reward: 1xBet account 123456789'),
    );
    expect(email.sendRewardApprovedEmail).toHaveBeenCalledWith(
      'member@example.com',
      '1xBet',
      7,
      out.vipEndsAt,
    );
  });

  it('uses the extend action for a member whose VIP is live', async () => {
    const { svc, subscriptions } = setup({
      user: { isVip: true, vipExpiresAt: new Date(Date.now() + 3 * DAY) },
    });
    await svc.approve(ADMIN, C1);
    expect(subscriptions.adminGrantDuration.mock.calls[0][3]).toBe(
      SubscriptionAuditAction.ADMIN_EXTEND,
    );
  });

  it('refuses a claim that is not pending, or a member who was already rewarded', async () => {
    await expect(
      setup({ found: claim({ status: 'approved' }) }).svc.approve(ADMIN, C1),
    ).rejects.toBeInstanceOf(ConflictException);
    const twice = setup({ approvedCount: 1 });
    await expect(twice.svc.approve(ADMIN, C1)).rejects.toThrow(
      /one per member/,
    );
    expect(twice.subscriptions.adminGrantDuration).not.toHaveBeenCalled();
  });

  it('a concurrent review (0 rows updated) grants nothing', async () => {
    const { svc, claims, subscriptions } = setup();
    claims.update.mockResolvedValueOnce({ affected: 0 });
    await expect(svc.approve(ADMIN, C1)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(subscriptions.adminGrantDuration).not.toHaveBeenCalled();
  });

  it('puts the claim back to pending when the grant fails', async () => {
    const { svc, claims, subscriptions, email } = setup();
    subscriptions.adminGrantDuration.mockRejectedValue(new Error('db down'));
    await expect(svc.approve(ADMIN, C1)).rejects.toThrow('db down');
    expect(claims.update).toHaveBeenLastCalledWith(
      { id: C1, status: 'approved' },
      { status: 'pending', reviewedBy: null, reviewedAt: null },
    );
    expect(email.sendRewardApprovedEmail).not.toHaveBeenCalled();
  });

  /**
   * End to end through the REAL SubscriptionsService.adminGrantDuration (the
   * code behind POST /users/:id/grant-vip and /extend-vip), repositories mocked.
   */
  function realSubscriptions(current: Subscription | null) {
    const plan = Object.assign(new Plan(), {
      id: 'plan-7',
      code: 'custom-7d',
      name: '7-day admin grant',
      priceMinor: 0,
      currency: 'GHS',
      interval: PlanInterval.DAY,
      intervalCount: 7,
      graceDays: 0,
    });
    const subRepo = {
      findOne: jest.fn().mockResolvedValue(current),
      create: jest.fn((x) => Object.assign(new Subscription(), x)),
      save: jest.fn((x) =>
        Promise.resolve(Object.assign(x, { id: x.id ?? 'sub-new' })),
      ),
    };
    const userRepo = { update: jest.fn().mockResolvedValue({}) };
    const auditRepo = {
      create: jest.fn((x) => x),
      save: jest.fn().mockResolvedValue({}),
    };
    const repos = new Map<unknown, unknown>([
      [Subscription, subRepo],
      [User, userRepo],
      [SubscriptionAuditLog, auditRepo],
    ]);
    const manager = {
      getRepository: (e: unknown) => repos.get(e),
      query: jest.fn().mockResolvedValue([{ id: U1 }]),
    };
    const plans: any = {
      findOne: jest.fn().mockResolvedValue(plan),
      save: jest.fn(),
    };
    const dataSource: any = { transaction: jest.fn((cb: any) => cb(manager)) };
    const service = new SubscriptionsService(
      plans,
      {} as any,
      {} as any,
      {} as any,
      dataSource,
      {} as any,
    );
    return { service, userRepo, auditRepo };
  }

  it('a member without VIP gets VIP until now + 7 days', async () => {
    const { service, auditRepo } = realSubscriptions(null);
    const { svc } = setup({ subscriptions: service });
    const before = Date.now();
    const out = await svc.approve(ADMIN, C1);
    const days = (out.vipEndsAt.getTime() - before) / DAY;
    expect(days).toBeGreaterThanOrEqual(7 - 1e-3);
    expect(days).toBeLessThan(7 + 1e-3);
    expect(auditRepo.save).toHaveBeenCalled();
  });

  it('a live VIP member has the end date moved 7 days later', async () => {
    const end = new Date(Date.now() + 10 * DAY);
    const current = Object.assign(new Subscription(), {
      id: 'sub-live',
      userId: U1,
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: new Date(Date.now() - 20 * DAY),
      currentPeriodEnd: end,
      graceEndsAt: end,
    });
    const { service, userRepo } = realSubscriptions(current);
    const { svc } = setup({
      subscriptions: service,
      user: { isVip: true, vipExpiresAt: end },
    });
    const out = await svc.approve(ADMIN, C1);
    expect(out.vipEndsAt.getTime() - end.getTime()).toBe(7 * DAY);
    expect(userRepo.update).toHaveBeenCalledWith(
      { id: U1 },
      expect.objectContaining({ isVip: true, vipExpiresAt: out.vipEndsAt }),
    );
  });
});

describe('RewardClaimsService.reject', () => {
  it('needs a reason, stores it and emails the member', async () => {
    const { svc, claims, email } = setup();
    await expect(svc.reject(ADMIN, C1, '  ')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await svc.reject(ADMIN, C1, 'Account not found in our affiliate dashboard');
    expect(claims.update).toHaveBeenCalledWith(
      { id: C1, status: 'pending' },
      expect.objectContaining({
        status: 'rejected',
        reviewedBy: ADMIN,
        reviewNote: 'Account not found in our affiliate dashboard',
      }),
    );
    expect(email.sendRewardRejectedEmail).toHaveBeenCalledWith(
      'member@example.com',
      '1xBet',
      'Account not found in our affiliate dashboard',
    );
  });

  it('DTO: the reason is required, 3 to 300 characters', () => {
    const errs = (o: object) =>
      validateSync(plainToInstance(RejectRewardClaimDto, o)).map(
        (e) => e.property,
      );
    expect(errs({})).toContain('reason');
    expect(errs({ reason: ' a ' })).toContain('reason');
    expect(errs({ reason: 'r'.repeat(301) })).toContain('reason');
    expect(errs({ reason: 'Not a new account' })).toEqual([]);
  });

  it('refuses an already reviewed claim', async () => {
    await expect(
      setup({ found: claim({ status: 'rejected' }) }).svc.reject(
        ADMIN,
        C1,
        'Duplicate',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
