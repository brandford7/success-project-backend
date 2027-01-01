import 'reflect-metadata';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod, Type } from '@nestjs/common';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
import { ROLES_KEY } from './decorators/roles.decorator';
import { AuthController } from '../auth/auth.controller';
import { UsersController } from '../users/users.controller';
import { TipsController } from '../tips/tips.controller';
import { PicksController } from '../pick/pick.controller';
import { LeaguesController } from '../league/league.controller';
import { PaymentsController } from '../payments/payments.controller';
import { SubscriptionsController } from '../subscriptions/subscriptions.controller';
import { GamificationController } from '../gamification/gamification.controller';
import { NotificationsController } from '../notifications/notifications.controller';
import { HealthController } from '../health/health.controller';
import {
  GoController,
  PromotionsController,
} from '../promotions/promotions.controller';
import { AdminPromotionsController } from '../promotions/admin-promotions.controller';
import {
  AdminBookingCodesController,
  AdminRewardClaimsController,
  BookingCodesController,
  RewardClaimsController,
} from '../promotions/booking.controller';
import { AdminTipsController } from '../admin-tips/admin-tips.controller';
import { AdminPricingController } from '../subscriptions/admin-pricing.controller';
import { TipstersController } from '../tipsters/tipsters.controller';
import { AdminTipstersController } from '../tipsters/admin-tipsters.controller';

/**
 * Route-posture regression test.
 *
 * Authentication is enforced by a GLOBAL guard, so the dangerous direction is
 * a route accidentally marked @Public(). This test enumerates every handler of
 * every controller and fails if a state-changing route is public without being
 * on an explicit, reviewed allowlist.
 */
const controllers: Type<unknown>[] = [
  AuthController,
  UsersController,
  TipsController,
  PicksController,
  LeaguesController,
  PaymentsController,
  SubscriptionsController,
  GamificationController,
  NotificationsController,
  HealthController,
  PromotionsController,
  GoController,
  AdminPromotionsController,
  BookingCodesController,
  RewardClaimsController,
  AdminBookingCodesController,
  AdminRewardClaimsController,
  AdminTipsController,
  AdminPricingController,
  TipstersController,
  AdminTipstersController,
];

/** Public, state-changing routes that are public BY DESIGN. */
const PUBLIC_MUTATIONS_ALLOWLIST = new Set([
  'AuthController.register', // sign-up
  'AuthController.login',
  'AuthController.refresh' /* handler name below */,
  'AuthController.refreshTokens',
  'AuthController.forgotPassword',
  'AuthController.resetPassword',
  'AuthController.verifyEmail',
  'PaymentsController.handleWebhook', // signature-verified inside the gateway
  'PromotionsController.views', // impression counter: throttled, ids joined against partners
]);

interface Route {
  id: string;
  method: RequestMethod;
  path: string;
  isPublic: boolean;
  roles?: string[];
}

function routesOf(ctrl: Type<unknown>): Route[] {
  const proto = ctrl.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor')
    .map((name) => ({ name, fn: proto[name] as (...a: unknown[]) => unknown }))
    .filter(
      ({ fn }) =>
        typeof fn === 'function' && Reflect.hasMetadata(METHOD_METADATA, fn),
    )
    .map(({ name, fn }) => ({
      id: `${ctrl.name}.${name}`,
      method: Reflect.getMetadata(METHOD_METADATA, fn) as RequestMethod,
      path: String(Reflect.getMetadata(PATH_METADATA, fn)),
      // Handler metadata wins, else the controller's (same precedence as the
      // global guards' getAllAndOverride).
      isPublic:
        (Reflect.getMetadata(IS_PUBLIC_KEY, fn) ??
          Reflect.getMetadata(IS_PUBLIC_KEY, ctrl)) === true,
      roles: (Reflect.getMetadata(ROLES_KEY, fn) ??
        Reflect.getMetadata(ROLES_KEY, ctrl)) as string[] | undefined,
    }));
}

const all = controllers.flatMap(routesOf);

describe('route posture', () => {
  it('discovers a meaningful number of routes', () => {
    expect(all.length).toBeGreaterThan(40);
  });

  it('no state-changing route is public unless explicitly allowlisted', () => {
    const offenders = all
      .filter((r) => r.method !== RequestMethod.GET && r.isPublic)
      .filter((r) => !PUBLIC_MUTATIONS_ALLOWLIST.has(r.id))
      .map((r) => r.id);
    expect(offenders).toEqual([]);
  });

  it('every admin-looking route is role-protected', () => {
    const adminish = all.filter((r) =>
      /admin|grant|revoke|audit|vip\/stats|check-expired|seed|usage/i.test(
        `${r.id} ${r.path}`,
      ),
    );
    const unprotected = adminish
      .filter((r) => !r.isPublic)
      .filter((r) => !(r.roles ?? []).includes('admin'))
      // user-facing look-alikes that are legitimately for the signed-in user
      .filter((r) => !/Gamification|check-?in|streak/i.test(r.id))
      // user-scoped session revocation (ownership is enforced in AuthService)
      .filter((r) => r.id !== 'AuthController.revokeSession')
      .map((r) => r.id);
    expect(unprotected).toEqual([]);
  });

  it('profile contact-detail routes exist and need a signed-in user', () => {
    const ids = [
      'AuthController.requestEmailChange',
      'AuthController.cancelPendingEmail',
      'AuthController.setContactPhone',
      'AuthController.removeContactPhone',
    ];
    const found = all.filter((r) => ids.includes(r.id));
    expect(found.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      [
        `${RequestMethod.POST} me/email`,
        `${RequestMethod.DELETE} me/pending-email`,
        `${RequestMethod.PUT} me/phone`,
        `${RequestMethod.DELETE} me/phone`,
      ].sort(),
    );
    for (const r of found) expect(r.isPublic).toBe(false);
  });

  it('every promotions admin route requires the admin role and is not public', () => {
    const admin = all.filter((r) =>
      r.id.startsWith('AdminPromotionsController.'),
    );
    expect(admin.length).toBeGreaterThanOrEqual(10);
    for (const r of admin) {
      expect(r.isPublic).toBe(false);
      expect(r.roles).toContain('admin');
    }
  });

  it('booking codes and reward claims: admin routes need the admin role; members need to sign in to claim', () => {
    const admin = all.filter(
      (r) =>
        r.id.startsWith('AdminBookingCodesController.') ||
        r.id.startsWith('AdminRewardClaimsController.'),
    );
    expect(admin.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      [
        `${RequestMethod.GET} /`,
        `${RequestMethod.GET} tips`,
        `${RequestMethod.POST} /`,
        `${RequestMethod.DELETE} :id`,
        `${RequestMethod.GET} /`,
        `${RequestMethod.POST} :id/approve`,
        `${RequestMethod.POST} :id/reject`,
      ].sort(),
    );
    for (const r of admin) {
      expect(r.isPublic).toBe(false);
      expect(r.roles).toContain('admin');
    }
    const claims = all.filter((r) => r.id.startsWith('RewardClaimsController.'));
    expect(claims.map((r) => r.id).sort()).toEqual([
      'RewardClaimsController.myClaims',
      'RewardClaimsController.submit',
    ]);
    for (const r of claims) expect(r.isPublic).toBe(false);
    const pub = all.filter((r) => r.id.startsWith('BookingCodesController.'));
    expect(pub.map((r) => `${r.method} ${r.isPublic}`)).toEqual([
      `${RequestMethod.GET} true`,
    ]);
  });

  it('every VIP pricing admin route requires the admin role and is not public', () => {
    const admin = all.filter((r) => r.id.startsWith('AdminPricingController.'));
    expect(admin.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      [
        `${RequestMethod.GET} /`,
        `${RequestMethod.PUT} prices`,
        `${RequestMethod.PUT} gateways`,
      ].sort(),
    );
    for (const r of admin) {
      expect(r.isPublic).toBe(false);
      expect(r.roles).toContain('admin');
    }
  });

  it('every tipster admin route requires the admin role and is not public', () => {
    const admin = all.filter((r) =>
      r.id.startsWith('AdminTipstersController.'),
    );
    expect(admin.length).toBe(12);
    for (const r of admin) {
      expect(r.isPublic).toBe(false);
      expect(r.roles).toContain('admin');
    }
  });

  it('tipster routes: only the list, profile and sitemap are public; posting needs the tipster role', () => {
    const t = all.filter((r) => r.id.startsWith('TipstersController.'));
    expect(
      t
        .filter((r) => r.isPublic)
        .map((r) => r.id)
        .sort(),
    ).toEqual([
      'TipstersController.list',
      'TipstersController.profile',
      'TipstersController.sitemap',
    ]);
    for (const id of ['postTip', 'updateTip', 'withdrawTip']) {
      const r = t.find((x) => x.id === `TipstersController.${id}`)!;
      expect(r.isPublic).toBe(false);
      expect(r.roles).toEqual(['tipster']);
    }
    // no tipster route can settle a tip
    expect(t.some((r) => /status|settle/i.test(r.path))).toBe(false);
  });

  it('public GET routes are an explicit, reviewed list (read-only catalogue/feeds/probes)', () => {
    const publicGets = all
      .filter((r) => r.method === RequestMethod.GET && r.isPublic)
      .map((r) => r.id)
      .sort();
    expect(publicGets).toEqual(
      [
        'BookingCodesController.list', // VIP codes only for VIP members (service + spec)
        'GamificationController.board',
        'GamificationController.catalogue',
        'HealthController.check',
        'HealthController.liveness',
        'HealthController.readiness',
        'LeaguesController.byCountry',
        'LeaguesController.findAll',
        'LeaguesController.popular',
        'LeaguesController.search',
        'NotificationsController.config',
        'PaymentsController.getPaymentConfig',
        'PicksController.getAllPicks',
        'GoController.go',
        'PromotionsController.list',
        'PromotionsController.logo',
        'PicksController.getPopular',
        'SubscriptionsController.listPlans',
        'SubscriptionsController.pricingView',
        'TipsController.facets',
        'TipsController.findAll',
        'TipsController.findOne',
        'TipsController.getStatistics',
        'TipsController.record',
        'TipsController.teasers',
        'TipstersController.list',
        'TipstersController.profile',
        'TipstersController.sitemap',
      ].sort(),
    );
  });
});
