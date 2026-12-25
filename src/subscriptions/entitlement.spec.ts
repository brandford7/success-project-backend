import { hasVipAccess, isInGrace } from './entitlement';
import { User } from '../users/entities/user.entity';
import { PublicUserDto } from '../auth/dto/auth-response.dto';

const DAY = 86_400_000;
const now = new Date('2027-01-24T12:00:00Z');

function user(over: Partial<User> = {}): User {
  return Object.assign(new User(), {
    id: 'u1',
    email: 'a@b.co',
    phoneNumber: null,
    roles: [],
    isVip: false,
    vipExpiresAt: null,
    emailVerifiedAt: null,
    createdAt: now,
    ...over,
  });
}

describe('VIP entitlement (single source of truth)', () => {
  it('active subscription in period: access', () => {
    const u = user({
      vipAccess: {
        status: 'active',
        currentPeriodEnd: new Date(now.getTime() + 5 * DAY),
        graceEndsAt: new Date(now.getTime() + 8 * DAY),
      },
    });
    expect(hasVipAccess(u, now)).toBe(true);
    expect(isInGrace(u, now)).toBe(false);
  });

  it('REGRESSION M4: past_due inside grace keeps access everywhere (period ended, grace not)', () => {
    const u = user({
      // the denormalised cache says the period ended: the old check returned false
      isVip: true,
      vipExpiresAt: new Date(now.getTime() - DAY),
      vipAccess: {
        status: 'past_due',
        currentPeriodEnd: new Date(now.getTime() - DAY),
        graceEndsAt: new Date(now.getTime() + 2 * DAY),
      },
    });
    expect(hasVipAccess(u, now)).toBe(true);
    expect(isInGrace(u, now)).toBe(true);
  });

  it('past_due after grace: no access', () => {
    const u = user({
      vipAccess: {
        status: 'past_due',
        currentPeriodEnd: new Date(now.getTime() - 5 * DAY),
        graceEndsAt: new Date(now.getTime() - DAY),
      },
    });
    expect(hasVipAccess(u, now)).toBe(false);
  });

  it('no live subscription loaded (null) overrides a stale cache flag', () => {
    const u = user({
      isVip: true,
      vipExpiresAt: new Date(now.getTime() + DAY),
      vipAccess: null,
    });
    expect(hasVipAccess(u, now)).toBe(false);
  });

  it('falls back to the cache only when no snapshot was loaded', () => {
    expect(
      hasVipAccess(
        user({ isVip: true, vipExpiresAt: new Date(now.getTime() + DAY) }),
        now,
      ),
    ).toBe(true);
  });

  it('User.hasActiveVip delegates to the same rule', () => {
    const u = user({
      vipAccess: {
        status: 'past_due',
        currentPeriodEnd: new Date(Date.now() - DAY),
        graceEndsAt: new Date(Date.now() + DAY),
      },
    });
    expect(u.hasActiveVip()).toBe(true);
  });

  it('/users/me exposes hasVipAccess and the subscription grace window', () => {
    const graceEnd = new Date(Date.now() + 2 * DAY);
    const dto = PublicUserDto.from(
      user({
        vipAccess: {
          status: 'past_due',
          currentPeriodEnd: new Date(Date.now() - DAY),
          graceEndsAt: graceEnd,
        },
      }),
    );
    expect(dto.isVip).toBe(true);
    expect(dto.hasVipAccess).toBe(true);
    expect(dto.subscription).toMatchObject({
      status: 'past_due',
      inGrace: true,
      accessEndsAt: graceEnd,
    });
    expect(
      PublicUserDto.from(user({ vipAccess: null })).subscription,
    ).toBeNull();
  });
});
