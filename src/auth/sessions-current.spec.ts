import { deviceLabelFor } from './device-label';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { User } from '../users/entities/user.entity';

describe('device labels', () => {
  it.each([
    [
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
      'Chrome on Android',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      'Safari on iPhone',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
      'Edge on Windows',
    ],
    ['curl/8.5.0', 'Other app or browser'],
    [null, 'Other app or browser'],
  ])('%s -> %s', (ua, label) => {
    expect(deviceLabelFor(ua)).toBe(label);
  });
});

describe('GET /auth/sessions marks "this device" from the access token sid', () => {
  it('flags only the session whose family matches the caller and never returns tokens', async () => {
    const tokenService: any = {
      listActiveSessions: jest.fn().mockResolvedValue([
        {
          id: 's1',
          familyId: 'fam-A',
          userAgent: 'curl/8',
          ipAddress: '1.1.1.1',
          createdAt: new Date(),
          lastUsedAt: null,
          expiresAt: new Date(),
          tokenHash: 'SECRET',
        },
        {
          id: 's2',
          familyId: 'fam-B',
          userAgent: null,
          ipAddress: null,
          createdAt: new Date(),
          lastUsedAt: null,
          expiresAt: new Date(),
          tokenHash: 'SECRET',
        },
      ]),
      findFamilyIdByRawToken: jest.fn(),
    };
    const svc = new AuthService(
      {} as any,
      {} as any,
      {} as any,
      tokenService,
      {} as any,
      {} as any,
      {} as any,
    );
    const out = await svc.listSessions('u1', undefined, 'fam-B');
    expect(out.map((s) => [s.id, s.isCurrent, s.current])).toEqual([
      ['s1', false, false],
      ['s2', true, true],
    ]);
    expect(out[1].deviceLabel).toBe('Other app or browser');
    expect(JSON.stringify(out)).not.toContain('SECRET');
    expect(tokenService.findFamilyIdByRawToken).not.toHaveBeenCalled();
  });

  it('JwtStrategy carries the sid claim onto the request user', async () => {
    const u = Object.assign(new User(), {
      id: 'u1',
      tokenVersion: 2,
      roles: [],
    });
    const strategy = new JwtStrategy(
      { jwtSecret: 's'.repeat(40), jwtIssuer: 'i', jwtAudience: 'a' } as any,
      { findAuthUser: jest.fn().mockResolvedValue(u) } as any,
    );
    const out = await strategy.validate({
      sub: 'u1',
      tv: 2,
      sid: 'fam-B',
    } as any);
    expect(out.sessionId).toBe('fam-B');
  });
});
