import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppThrottlerGuard } from '../common/guards/app-throttler.guard';
import { AppConfigService } from '../config/app-config.service';
import * as request from 'supertest';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';
import { KeyedRateLimiter } from '../common/keyed-rate-limiter';
import {
  REFRESH_FAILURE_WEIGHT,
  REFRESH_LIMITS,
  REFRESH_TOKEN_LIMIT,
  THROTTLERS,
} from '../common/throttler.config';

/**
 * Real ThrottlerGuard + real storage + the real AuthController decorators:
 * proves the per-route limits actually take effect and that the keys behave
 * (shared-NAT users are not locked out, hammering IPs and replayed tokens are).
 */
describe('POST /auth/refresh throttling', () => {
  let app: NestExpressApplication;
  const authService = {
    refreshTokens: jest.fn(),
    forgotPassword: jest.fn().mockResolvedValue({ message: 'sent' }),
  };

  async function boot(trustProxy: boolean, ssrSecret?: string) {
    const mod = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLERS)],
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        KeyedRateLimiter,
        { provide: AppConfigService, useValue: { ssrProxySecret: ssrSecret } },
        { provide: APP_GUARD, useClass: AppThrottlerGuard },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    }).compile();
    app = mod.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix('api');
    app.set('trust proxy', trustProxy ? 1 : false);
    await app.init();
  }

  const refresh = (ip: string, token: string) =>
    request(app.getHttpServer())
      .post('/api/auth/refresh')
      .set('X-Forwarded-For', ip)
      .send({ refreshToken: token });

  beforeEach(() => {
    authService.refreshTokens.mockReset();
    authService.forgotPassword
      .mockReset()
      .mockResolvedValue({ message: 'sent' });
    authService.refreshTokens.mockImplementation((t: string) =>
      Promise.resolve({ accessToken: 'a', refreshToken: 'next-' + t }),
    );
  });

  afterEach(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  describe('behind a trusted proxy', () => {
    beforeEach(() => boot(true));

    it('many different users behind ONE shared IP can all refresh (old cap was 20 per minute)', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 90; i++) {
        statuses.push(
          (await refresh('198.51.100.7', `user-token-${i}`)).status,
        );
      }
      expect(statuses.every((s) => s === 200)).toBe(true);
    });

    it('an IP hammering invalid tokens is throttled with an accurate Retry-After; other IPs are unaffected', async () => {
      authService.refreshTokens.mockRejectedValue(
        new UnauthorizedException('Invalid refresh token'),
      );
      const expectedFailures = Math.floor(
        REFRESH_LIMITS.default.limit / REFRESH_FAILURE_WEIGHT,
      );
      let firstBlocked = -1;
      let last: request.Response | undefined;
      for (let i = 0; i < expectedFailures + 10; i++) {
        last = await refresh('203.0.113.50', `guess-${i}`);
        if (last.status === 429 && firstBlocked < 0) firstBlocked = i;
      }
      // Throttled after ~60 bad tokens, not after the 300 a success-only
      // counter would allow.
      expect(firstBlocked).toBeGreaterThan(expectedFailures - 5);
      expect(firstBlocked).toBeLessThanOrEqual(expectedFailures + 1);
      expect(last!.status).toBe(429);
      const retry = Number(last!.headers['retry-after']);
      expect(retry).toBeGreaterThan(0);
      expect(retry).toBeLessThanOrEqual(60);

      // A neighbour on a different IP can still refresh.
      authService.refreshTokens.mockResolvedValue({ accessToken: 'ok' });
      expect((await refresh('203.0.113.51', 'fine')).status).toBe(200);
    });

    it('failed attempts weigh more than successful rotations', async () => {
      // 60 successes from one IP are fine...
      for (let i = 0; i < 60; i++) {
        expect((await refresh('192.0.2.10', `ok-${i}`)).status).toBe(200);
      }
      // ...but 60 failures from another IP exhaust the same ceiling.
      authService.refreshTokens.mockRejectedValue(
        new ForbiddenException('reuse'),
      );
      let blocked = false;
      for (let i = 0; i < 70; i++) {
        if ((await refresh('192.0.2.11', `bad-${i}`)).status === 429)
          blocked = true;
      }
      expect(blocked).toBe(true);
    });

    it('a replayed refresh token is limited per token, from any IP', async () => {
      const results: number[] = [];
      for (let i = 0; i < REFRESH_TOKEN_LIMIT + 3; i++) {
        // a different IP each time: the token key must not care
        results.push((await refresh(`10.9.${i}.1`, 'same-token')).status);
      }
      expect(
        results.slice(0, REFRESH_TOKEN_LIMIT).every((s) => s === 200),
      ).toBe(true);
      const over = await refresh('10.9.200.1', 'same-token');
      expect(over.status).toBe(429);
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
      // a different token from one of those IPs is untouched
      expect((await refresh('10.9.0.1', 'other-token')).status).toBe(200);
    });

    it('server-side failures are not charged to the IP', async () => {
      authService.refreshTokens.mockRejectedValue(new Error('db down'));
      for (let i = 0; i < 70; i++) await refresh('192.0.2.77', `t-${i}`);
      authService.refreshTokens.mockResolvedValue({ accessToken: 'ok' });
      expect((await refresh('192.0.2.77', 'later')).status).toBe(200);
    });
  });

  describe('without a trusted proxy (X-Forwarded-For is ignored)', () => {
    beforeEach(() => boot(false));

    it('rotating a spoofed X-Forwarded-For does not evade the failure throttle', async () => {
      authService.refreshTokens.mockRejectedValue(
        new UnauthorizedException('Invalid refresh token'),
      );
      let blocked = false;
      for (let i = 0; i < 80; i++) {
        const r = await refresh(`1.2.3.${i}`, `guess-${i}`);
        if (r.status === 429) blocked = true;
      }
      expect(blocked).toBe(true);
    });
  });

  describe('other auth routes', () => {
    beforeEach(() => boot(true));

    it('forgot-password: per-target-address cap silently stops mail-bombing, with the normal response', async () => {
      const call = (ip: string) =>
        request(app.getHttpServer())
          .post('/api/auth/forgot-password')
          .set('X-Forwarded-For', ip)
          .send({ email: 'Victim@Example.com' });
      for (let i = 0; i < 6; i++) {
        const r = await call(`172.16.0.${i}`); // different IPs each time
        expect(r.status).toBe(200);
      }
      // only the first 3 reached the service; the rest got the generic reply
      expect(authService.forgotPassword).toHaveBeenCalledTimes(3);
    });
  });
  describe('SSR visitor IP forwarding (X-SSR-Auth + X-SSR-Client-IP)', () => {
    const SECRET = 's'.repeat(40);
    beforeEach(() => boot(false, SECRET));

    const ssr = (secret: string | null, visitorIp: string, token: string) => {
      const r = request(app.getHttpServer())
        .post('/api/auth/refresh')
        .set('X-SSR-Client-IP', visitorIp)
        .send({ refreshToken: token });
      return secret ? r.set('X-SSR-Auth', secret) : r;
    };

    it('with the right secret each visitor gets their own bucket (SSR no longer shares one IP)', async () => {
      authService.refreshTokens.mockRejectedValue(
        new UnauthorizedException('Invalid refresh token'),
      );
      // visitor A burns their failure budget...
      let aBlocked = false;
      for (let i = 0; i < 70; i++) {
        if ((await ssr(SECRET, '198.51.100.1', `a-${i}`)).status === 429)
          aBlocked = true;
      }
      expect(aBlocked).toBe(true);
      // ...visitor B, same Nuxt server, is unaffected
      authService.refreshTokens.mockResolvedValue({ accessToken: 'ok' });
      expect((await ssr(SECRET, '198.51.100.2', 'b-1')).status).toBe(200);
    });

    it('a browser cannot spoof the visitor IP without the secret (wrong or missing secret = header ignored)', async () => {
      authService.refreshTokens.mockRejectedValue(
        new UnauthorizedException('Invalid refresh token'),
      );
      let blocked = false;
      for (let i = 0; i < 80; i++) {
        const secret = i % 2 ? 'wrong-secret-'.padEnd(40, 'x') : null;
        // rotating the claimed IP must not create fresh buckets
        const r = await ssr(secret, `203.0.113.${i}`, `g-${i}`);
        if (r.status === 429) blocked = true;
      }
      expect(blocked).toBe(true);
    });
  });
});
