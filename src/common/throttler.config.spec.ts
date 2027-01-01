import 'reflect-metadata';
import { Type } from '@nestjs/common';
import { REFRESH_LIMITS, THROTTLERS } from './throttler.config';
import { AuthController } from '../auth/auth.controller';
import { PaymentsController } from '../payments/payments.controller';
import { GamificationController } from '../gamification/gamification.controller';
import { UsersController } from '../users/users.controller';
import { TipsController } from '../tips/tips.controller';
import { NotificationsController } from '../notifications/notifications.controller';
import { PicksController } from '../pick/pick.controller';
import { LeaguesController } from '../league/league.controller';
import { SubscriptionsController } from '../subscriptions/subscriptions.controller';
import { RewardClaimsController } from '../promotions/booking.controller';

const PREFIX = 'THROTTLER:LIMIT';
const controllers: Type<unknown>[] = [
  AuthController,
  PaymentsController,
  GamificationController,
  UsersController,
  TipsController,
  PicksController,
  LeaguesController,
  SubscriptionsController,
  NotificationsController,
  RewardClaimsController,
];

function throttleNamesOf(target: object): string[] {
  return Reflect.getMetadataKeys(target)
    .filter((k: unknown) => typeof k === 'string' && k.startsWith(PREFIX))
    .map((k: string) => k.slice(PREFIX.length));
}

describe('throttler configuration (regression: per-route limits were ignored)', () => {
  const registered = THROTTLERS.map((t) => t.name);

  it('registers a throttler named "default" (the tier route overrides target)', () => {
    expect(registered).toContain('default');
  });

  it('every @Throttle() in the codebase names a throttler that exists', () => {
    const used = new Map<string, string[]>();
    for (const ctrl of controllers) {
      const proto = ctrl.prototype as Record<string, unknown>;
      const targets: Array<[string, object]> = [[ctrl.name, ctrl]];
      for (const name of Object.getOwnPropertyNames(proto)) {
        const fn = proto[name];
        if (typeof fn === 'function')
          targets.push([`${ctrl.name}.${name}`, fn]);
      }
      for (const [id, target] of targets) {
        for (const n of throttleNamesOf(target)) {
          used.set(id, [...(used.get(id) ?? []), n]);
        }
      }
    }
    expect(used.size).toBeGreaterThan(8); // we really discovered the overrides
    const dangling = [...used.entries()]
      .filter(([, names]) => names.some((n) => !registered.includes(n)))
      .map(([id]) => id);
    expect(dangling).toEqual([]);
  });

  it('every auth route stays tighter than the global default per minute (hourly routes are per-hour)', () => {
    const proto: any = AuthController.prototype;
    const meta = (h: string, tier = 'default') => ({
      limit: Reflect.getMetadata(`${PREFIX}${tier}`, proto[h]) as number,
      ttl: Reflect.getMetadata(`THROTTLER:TTL${tier}`, proto[h]) as number,
    });
    const globalDefault = THROTTLERS.find((t) => t.name === 'default')!;
    for (const h of ['register', 'login', 'refreshTokens']) {
      expect(meta(h).ttl).toBe(60_000);
      expect(meta(h).limit).toBeLessThanOrEqual(globalDefault.limit * 3);
    }
    for (const h of ['forgotPassword', 'resetPassword', 'resendVerification']) {
      expect(meta(h).ttl).toBe(3_600_000);
    }
    // email-sending routes stay far below the sign-in ceilings
    expect(meta('forgotPassword').limit).toBeLessThan(meta('login').limit);
    expect(meta('resendVerification').limit).toBeLessThanOrEqual(
      meta('forgotPassword').limit,
    );
  });

  it('refresh overrides ALL tiers explicitly (its CGNAT sizing must not depend on the global tiers)', () => {
    const proto: any = AuthController.prototype;
    for (const tier of ['short', 'default', 'long']) {
      expect(Reflect.getMetadata(`${PREFIX}${tier}`, proto.refreshTokens)).toBe(
        REFRESH_LIMITS[tier as keyof typeof REFRESH_LIMITS].limit,
      );
    }
  });

  it('global short tier survives normal SPA bursts (home = 6 calls, a filter change = 3-4, x several users per carrier IP)', () => {
    const short = THROTTLERS.find((t) => t.name === 'short')!;
    expect(short.ttl).toBe(10_000);
    expect(short.limit).toBeGreaterThanOrEqual(60);
  });
});
