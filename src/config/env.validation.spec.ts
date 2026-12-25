import { validateEnvironment } from './env.validation';

const secretA = 'a'.repeat(40);

const base = (over: Record<string, unknown> = {}) => ({
  NODE_ENV: 'development',
  DB_HOST: 'localhost',
  DB_USERNAME: 'postgres',
  DB_PASSWORD: 'pw',
  DB_NAME: 'db',
  JWT_SECRET: secretA,
  FRONTEND_URL: 'http://localhost:3000',
  ...over,
});

describe('validateEnvironment', () => {
  it('accepts a complete development environment and applies safe defaults', () => {
    const env = validateEnvironment(base());
    expect(env.PORT).toBe(3001);
    expect(env.JWT_ACCESS_TTL).toBe('15m');
    expect(env.BCRYPT_ROUNDS).toBe(12);
    expect(env.DB_SYNCHRONIZE).toBe(false);
    expect(env.EMAIL_PROVIDER).toBe('resend');
    expect(env.EMAIL_DAILY_LIMIT).toBe(100);
  });

  it('fails fast when the JWT secret is missing', () => {
    expect(() => validateEnvironment(base({ JWT_SECRET: undefined }))).toThrow(
      /JWT_SECRET/,
    );
  });

  it('rejects weak (short) secrets', () => {
    expect(() => validateEnvironment(base({ JWT_SECRET: 'short' }))).toThrow(
      /at least 32/,
    );
  });

  it('does not require (or care about) the removed JWT_REFRESH_SECRET', () => {
    expect(() =>
      validateEnvironment(base({ JWT_REFRESH_SECRET: 'whatever' })),
    ).not.toThrow();
  });

  it('rejects a bcrypt cost below 12', () => {
    expect(() => validateEnvironment(base({ BCRYPT_ROUNDS: '10' }))).toThrow(
      /BCRYPT_ROUNDS/,
    );
  });

  it('makes DB_SYNCHRONIZE unreachable in production', () => {
    expect(() =>
      validateEnvironment(
        base({
          NODE_ENV: 'production',
          TRUST_PROXY_HOPS: '1',
          DB_SYNCHRONIZE: 'true',
          FRONTEND_URL: 'https://app.example.com',
        }),
      ),
    ).toThrow(/DB_SYNCHRONIZE/);
  });

  it('requires https FRONTEND_URL in production', () => {
    expect(() =>
      validateEnvironment(
        base({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '1' }),
      ),
    ).toThrow(/https/);
  });

  it('rejects a half-configured payment gateway in production (unverifiable webhooks)', () => {
    expect(() =>
      validateEnvironment(
        base({
          NODE_ENV: 'production',
          TRUST_PROXY_HOPS: '1',
          FRONTEND_URL: 'https://app.example.com',
          PAYSTACK_SECRET_KEY: 'sk',
        }),
      ),
    ).toThrow(/Paystack is partially configured/);
  });

  it('allows a gateway to be entirely absent in production', () => {
    expect(() =>
      validateEnvironment(
        base({
          NODE_ENV: 'production',
          TRUST_PROXY_HOPS: '1',
          FRONTEND_URL: 'https://app.example.com',
        }),
      ),
    ).not.toThrow();
  });

  it('requires ADMIN_* only when seeding is enabled, and a long password', () => {
    expect(() => validateEnvironment(base({ SEED_ADMIN: 'true' }))).toThrow(
      /ADMIN_EMAIL/,
    );
    expect(() =>
      validateEnvironment(
        base({
          SEED_ADMIN: 'true',
          ADMIN_EMAIL: 'a@b.co',
          ADMIN_PASSWORD: 'short',
        }),
      ),
    ).toThrow(/ADMIN_PASSWORD/);
  });

  it('only accepts the supported email providers', () => {
    expect(() =>
      validateEnvironment(base({ EMAIL_PROVIDER: 'mailgun' })),
    ).toThrow(/EMAIL_PROVIDER/);
    expect(() =>
      validateEnvironment(base({ EMAIL_PROVIDER: 'sendgrid' })),
    ).not.toThrow();
  });

  it('treats typos in boolean flags as false, never as true', () => {
    expect(
      validateEnvironment(base({ DB_SYNCHRONIZE: 'ture' })).DB_SYNCHRONIZE,
    ).toBe(false);
  });

  it('does not echo secret values in error messages', () => {
    try {
      validateEnvironment(base({ JWT_SECRET: 'tooshort-secret-value' }));
      fail('should have thrown');
    } catch (e) {
      expect((e as Error).message).not.toContain('tooshort-secret-value');
    }
  });

  describe('TRUST_PROXY_HOPS', () => {
    const prodEnv = (over: Record<string, unknown> = {}) =>
      base({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://app.example.com',
        ...over,
      });

    it('must be set explicitly in production (fail fast)', () => {
      expect(() => validateEnvironment(prodEnv())).toThrow(/TRUST_PROXY_HOPS/);
    });

    it('accepts an explicit 0 (directly exposed) and 1 in production', () => {
      expect(() =>
        validateEnvironment(prodEnv({ TRUST_PROXY_HOPS: '0' })),
      ).not.toThrow();
      expect(
        validateEnvironment(prodEnv({ TRUST_PROXY_HOPS: '1' }))
          .TRUST_PROXY_HOPS,
      ).toBe(1);
    });

    it('stays optional outside production', () => {
      expect(validateEnvironment(base()).TRUST_PROXY_HOPS).toBeUndefined();
    });
  });

  describe('database TLS', () => {
    it('verifies the server certificate by default', () => {
      expect(
        validateEnvironment(base({ DB_SSL: 'true' }))
          .DB_SSL_REJECT_UNAUTHORIZED,
      ).toBe(true);
    });
    it('can be disabled only explicitly', () => {
      expect(
        validateEnvironment(
          base({ DB_SSL: 'true', DB_SSL_REJECT_UNAUTHORIZED: 'false' }),
        ).DB_SSL_REJECT_UNAUTHORIZED,
      ).toBe(false);
    });
  });
});
