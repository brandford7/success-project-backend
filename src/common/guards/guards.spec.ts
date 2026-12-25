import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { VipGuard } from './vip.guard';
import { RolesGuard } from './roles.guard';
import { JwtStrategy } from '../../auth/strategies/jwt.strategy';
import { Roles } from '../decorators/roles.decorator';
import { Public } from '../decorators/public.decorator';
import { User } from '../../users/entities/user.entity';

const DAY = 86_400_000;

function user(over: Partial<User> & { roleNames?: string[] } = {}): User {
  const u = new User();
  Object.assign(
    u,
    {
      id: 'u1',
      roles: (over.roleNames ?? ['user']).map((name) => ({ name })),
      isVip: false,
      vipExpiresAt: null,
      tokenVersion: 0,
      lockedUntil: null,
    },
    over,
  );
  return u;
}

function ctx(handler: (...a: unknown[]) => unknown, u?: User): any {
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user: u }) }),
  };
}

describe('User.hasActiveVip (single entitlement predicate)', () => {
  it('requires both the flag and an unexpired date', () => {
    expect(
      user({
        isVip: true,
        vipExpiresAt: new Date(Date.now() + DAY),
      }).hasActiveVip(),
    ).toBe(true);
    expect(
      user({
        isVip: true,
        vipExpiresAt: new Date(Date.now() - DAY),
      }).hasActiveVip(),
    ).toBe(false);
    expect(user({ isVip: true, vipExpiresAt: null }).hasActiveVip()).toBe(
      false,
    );
    expect(
      user({
        isVip: false,
        vipExpiresAt: new Date(Date.now() + DAY),
      }).hasActiveVip(),
    ).toBe(false);
  });
});

describe('VipGuard', () => {
  const guard = new VipGuard(new Reflector());
  const handler = () => undefined;

  it('allows an active VIP', () => {
    expect(
      guard.canActivate(
        ctx(
          handler,
          user({ isVip: true, vipExpiresAt: new Date(Date.now() + DAY) }),
        ),
      ),
    ).toBe(true);
  });

  it('allows admins', () => {
    expect(
      guard.canActivate(ctx(handler, user({ roleNames: ['admin'] }))),
    ).toBe(true);
  });

  it('blocks free users and lapsed VIPs', () => {
    expect(() => guard.canActivate(ctx(handler, user()))).toThrow(
      ForbiddenException,
    );
    expect(() =>
      guard.canActivate(
        ctx(
          handler,
          user({ isVip: true, vipExpiresAt: new Date(Date.now() - 1) }),
        ),
      ),
    ).toThrow(ForbiddenException);
  });

  it('blocks unauthenticated requests', () => {
    expect(() => guard.canActivate(ctx(handler, undefined))).toThrow(
      ForbiddenException,
    );
  });
});

describe('RolesGuard metadata-based decisions', () => {
  const guard = new RolesGuard(new Reflector());

  function route(roles?: string[], isPublic = false) {
    class C {
      handler() {
        return 1;
      }
    }
    if (roles)
      Roles(...roles)(
        C.prototype,
        'handler',
        Object.getOwnPropertyDescriptor(C.prototype, 'handler')!,
      );
    if (isPublic)
      Public()(
        C.prototype,
        'handler',
        Object.getOwnPropertyDescriptor(C.prototype, 'handler')!,
      );
    return C.prototype.handler;
  }

  it('forbids a user lacking the required role', () => {
    expect(() => guard.canActivate(ctx(route(['admin']), user()))).toThrow(
      ForbiddenException,
    );
  });

  it('allows a user with the required role', () => {
    expect(
      guard.canActivate(
        ctx(route(['admin']), user({ roleNames: ['user', 'admin'] })),
      ),
    ).toBe(true);
  });

  it('forbids when a role is required but nobody is authenticated', () => {
    expect(() => guard.canActivate(ctx(route(['admin']), undefined))).toThrow(
      ForbiddenException,
    );
  });

  it('lets routes with no role requirement through', () => {
    expect(guard.canActivate(ctx(route(), user()))).toBe(true);
  });
});

describe('JwtStrategy (token invalidation)', () => {
  const config: any = {
    jwtSecret: 's'.repeat(40),
    jwtIssuer: 'iss',
    jwtAudience: 'aud',
  };
  const build = (u: User | Error) => {
    const users: any = {
      findAuthUser: jest.fn(() =>
        u instanceof Error ? Promise.reject(u) : Promise.resolve(u),
      ),
    };
    return new JwtStrategy(config, users);
  };

  it('accepts a token whose version matches the user', async () => {
    const result = await build(user({ tokenVersion: 4 })).validate({
      sub: 'u1',
      tv: 4,
    } as any);
    expect(result.id).toBe('u1');
  });

  it('rejects a token issued before a password change / logout-all (stale tokenVersion)', async () => {
    await expect(
      build(user({ tokenVersion: 5 })).validate({ sub: 'u1', tv: 4 } as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('does not apply the login lockout to already-authenticated sessions (it would let an attacker sign a victim out)', async () => {
    const result = await build(
      user({ lockedUntil: new Date(Date.now() + 60_000) }),
    ).validate({ sub: 'u1', tv: 0 } as any);
    expect(result.id).toBe('u1');
  });

  it('rejects a payload with no subject', async () => {
    await expect(
      build(user()).validate({ tv: 0 } as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
