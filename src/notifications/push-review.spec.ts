import 'reflect-metadata';
import {
  isAcceptableExtraSuffix,
  validatePushEndpoint,
} from './endpoint-policy';
import { validateEnvironment } from '../config/env.validation';
import { AppConfigService } from '../config/app-config.service';
import { NotificationsController } from './notifications.controller';

const base = (over: Record<string, unknown> = {}) => ({
  NODE_ENV: 'development',
  DB_HOST: 'localhost',
  DB_USERNAME: 'u',
  DB_PASSWORD: 'p',
  DB_NAME: 'd',
  JWT_SECRET: 'a'.repeat(40),
  FRONTEND_URL: 'http://localhost:3000',
  ...over,
});

describe('PUSH_EXTRA_ENDPOINT_SUFFIXES hardening', () => {
  it.each([
    'com',
    '.com',
    'net',
    'uk',
    'co.uk',
    'com.au',
    'github.io',
    'herokuapp.com',
    'vercel.app',
    'amazonaws.com',
    '',
    'a b.example.com',
    '*.example.com',
    'localhost',
  ])('rejects broad / malformed entry %p', (entry) => {
    expect(isAcceptableExtraSuffix(entry)).toBe(false);
  });

  it.each([
    'push.example.net',
    '.push.example.net',
    'push.partner.co.uk',
    'web.push.example.org',
  ])('accepts a specific push-service domain %p', (entry) => {
    expect(isAcceptableExtraSuffix(entry)).toBe(true);
  });

  it('the original exploit (suffix "com" allowing https://evil.com) no longer works end to end', () => {
    expect(() =>
      validateEnvironment(base({ PUSH_EXTRA_ENDPOINT_SUFFIXES: 'com' })),
    ).toThrow(/bare TLD/);
    // and even if validation were bypassed, the config accessor drops it
    const cfg = new AppConfigService({
      get: (k: string) =>
        k === 'PUSH_EXTRA_ENDPOINT_SUFFIXES'
          ? 'com, push.example.net'
          : undefined,
    } as any);
    expect(cfg.pushExtraEndpointSuffixes).toEqual(['push.example.net']);
    expect(() =>
      validatePushEndpoint('https://evil.com/x', cfg.pushExtraEndpointSuffixes),
    ).toThrow();
    expect(
      validatePushEndpoint(
        'https://a.push.example.net/x',
        cfg.pushExtraEndpointSuffixes,
      ).host,
    ).toBe('a.push.example.net');
  });

  it('env validation accepts a valid list', () => {
    expect(() =>
      validateEnvironment(
        base({
          PUSH_EXTRA_ENDPOINT_SUFFIXES: 'push.example.net, push.partner.org',
        }),
      ),
    ).not.toThrow();
  });
});

describe('PUSH_ENCRYPTION_KEY', () => {
  it('is optional outside production (push just stays disabled without it)', () => {
    expect(() =>
      validateEnvironment(base({ VAPID_PRIVATE_KEY: 'x' })),
    ).not.toThrow();
  });

  it('an empty value (as shipped in .env.example) is treated as unset, not as too short', () => {
    expect(() =>
      validateEnvironment(base({ PUSH_ENCRYPTION_KEY: '' })),
    ).not.toThrow();
  });

  it('must be at least 32 characters when set', () => {
    expect(() =>
      validateEnvironment(base({ PUSH_ENCRYPTION_KEY: 'short' })),
    ).toThrow(/PUSH_ENCRYPTION_KEY must be at least 32/);
    expect(
      validateEnvironment(base({ PUSH_ENCRYPTION_KEY: 'k'.repeat(32) }))
        .PUSH_ENCRYPTION_KEY,
    ).toHaveLength(32);
  });

  it('is REQUIRED in production once VAPID is configured', () => {
    const prod = (over = {}) =>
      base({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://app.example.com',
        TRUST_PROXY_HOPS: '1',
        ...over,
      });
    expect(() => validateEnvironment(prod({ VAPID_PRIVATE_KEY: 'x' }))).toThrow(
      /PUSH_ENCRYPTION_KEY is required/,
    );
    expect(() =>
      validateEnvironment(
        prod({ VAPID_PRIVATE_KEY: 'x', PUSH_ENCRYPTION_KEY: 'k'.repeat(40) }),
      ),
    ).not.toThrow();
    // no VAPID at all (push disabled) needs no key
    expect(() => validateEnvironment(prod())).not.toThrow();
  });

  it('never appears in error messages', () => {
    try {
      validateEnvironment(
        base({ PUSH_ENCRYPTION_KEY: 'secret-value-too-short' }),
      );
    } catch (e) {
      expect((e as Error).message).not.toContain('secret-value-too-short');
    }
  });
});

describe('Swagger documents the error responses of the notification endpoints', () => {
  const proto: any = NotificationsController.prototype;
  const codes = (h: string): string[] =>
    Object.keys(
      (Reflect.getMetadata('swagger/apiResponse', proto[h]) ?? {}) as Record<
        string,
        unknown
      >,
    );

  it.each([
    ['subscribe', ['201', '400', '401', '429', '503']],
    ['unsubscribe', ['204', '400', '401', '429']],
    ['list', ['200', '401', '429']],
    ['getPreferences', ['200', '401', '429']],
    ['updatePreferences', ['200', '400', '401', '429']],
    ['test', ['200', '401', '429', '503']],
    ['broadcast', ['202', '400', '401', '403', '429', '503']],
  ])('%s documents %p', (handler, expected) => {
    expect(codes(handler)).toEqual(expect.arrayContaining(expected));
  });
});
