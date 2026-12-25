import { AuthController } from './auth.controller';
import { KeyedRateLimiter } from '../common/keyed-rate-limiter';

describe('AuthController', () => {
  const authService: any = {
    login: jest.fn().mockResolvedValue({ accessToken: 'a' }),
    refreshTokens: jest.fn().mockResolvedValue({ accessToken: 'a2' }),
    logout: jest.fn().mockResolvedValue({ message: 'ok' }),
  };
  const controller = new AuthController(
    authService,
    new KeyedRateLimiter({
      increment: jest.fn().mockResolvedValue({
        isBlocked: false,
        timeToExpire: 60,
        timeToBlockExpire: 0,
        totalHits: 1,
      }),
    }),
    { ssrProxySecret: undefined } as any,
  );
  const req: any = {
    ip: '203.0.113.9',
    get: (h: string) => (h === 'user-agent' ? 'jest-agent' : undefined),
  };

  it('passes the client IP and user agent as session context on login', async () => {
    await controller.login({ identifier: 'a@b.co', password: 'x' }, req);
    expect(authService.login).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ipAddress: '203.0.113.9',
        userAgent: 'jest-agent',
      }),
    );
  });

  it('refreshes from the body-supplied opaque token', async () => {
    await controller.refreshTokens({ refreshToken: 'opaque' }, req);
    expect(authService.refreshTokens).toHaveBeenCalledWith(
      'opaque',
      expect.objectContaining({ ipAddress: '203.0.113.9' }),
    );
  });

  it('logout revokes the presented refresh token', async () => {
    await controller.logout({ refreshToken: 'opaque' });
    expect(authService.logout).toHaveBeenCalledWith('opaque');
  });
});
