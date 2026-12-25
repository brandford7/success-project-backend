import { of } from 'rxjs';
import { CryptoGateway } from './crypto.gateway';
import {
  NOWPAYMENTS_LIVE_BASE_URL,
  NOWPAYMENTS_SANDBOX_BASE_URL,
} from './nowpayments-hosts';
import { validateEnvironment } from '../../config/env.validation';

const plan = { code: 'vip-monthly', priceMinor: 20000, currency: 'GHS' };

function build(baseUrl?: string) {
  const http: any = {
    // exchange-rate lookup (never a real call)
    get: jest.fn().mockReturnValue(of({ data: { rates: { USD: 0.08 } } })),
    post: jest
      .fn()
      .mockReturnValue(
        of({ data: { invoice_url: 'https://pay.example/inv' } }),
      ),
  };
  const config: any = {
    nowPayments: { apiKey: 'sandbox-key', ipnSecret: 'ipn', baseUrl },
    frontendUrl: 'https://app.example.pages.dev',
    backendUrl: 'https://my-tunnel.example.dev',
  };
  const users: any = {
    findById: jest.fn().mockResolvedValue({ id: 'u1', email: 'a@b.co' }),
  };
  return { gw: new CryptoGateway(config, http, users), http };
}

describe('NOWPayments base URL (live vs sandbox)', () => {
  it('uses the LIVE API by default', async () => {
    const { gw, http } = build(undefined);
    await gw.initialize({ userId: 'u1', plan, reference: 'crypto_r1' } as any);
    expect(http.post.mock.calls[0][0]).toBe(
      `${NOWPAYMENTS_LIVE_BASE_URL}/invoice`,
    );
  });

  it('uses the SANDBOX API when configured, sends the key only there', async () => {
    const { gw, http } = build(NOWPAYMENTS_SANDBOX_BASE_URL);
    await gw.initialize({ userId: 'u1', plan, reference: 'crypto_r2' } as any);
    const [url, , opts] = http.post.mock.calls[0];
    expect(url).toBe('https://api-sandbox.nowpayments.io/v1/invoice');
    expect(opts.headers['x-api-key']).toBe('sandbox-key');
  });

  it('builds the IPN URL from BACKEND_URL (a tunnel works) and success/cancel from FRONTEND_URL routes that exist', async () => {
    const { gw, http } = build(NOWPAYMENTS_SANDBOX_BASE_URL);
    await gw.initialize({ userId: 'u1', plan, reference: 'crypto_r3' } as any);
    const payload = http.post.mock.calls[0][1];
    expect(payload.ipn_callback_url).toBe(
      'https://my-tunnel.example.dev/api/payments/webhook/crypto',
    );
    // frontend/app/pages/vip/callback.vue reads ?gateway & ?reference
    expect(payload.success_url).toBe(
      'https://app.example.pages.dev/vip/callback?gateway=crypto&reference=crypto_r3',
    );
    expect(payload.cancel_url).toBe(
      'https://app.example.pages.dev/vip/pricing',
    );
    expect(payload.order_id).toBe('crypto_r3');
  });
});

describe('NOWPAYMENTS_BASE_URL validation (SSRF guard)', () => {
  const base = (v?: string) => ({
    NODE_ENV: 'development',
    DB_HOST: 'localhost',
    DB_USERNAME: 'postgres',
    DB_PASSWORD: 'pw',
    DB_NAME: 'db',
    JWT_SECRET: 'a'.repeat(40),
    FRONTEND_URL: 'http://localhost:3000',
    ...(v === undefined ? {} : { NOWPAYMENTS_BASE_URL: v }),
  });

  it.each([
    [undefined, undefined],
    ['', undefined],
    [NOWPAYMENTS_LIVE_BASE_URL, NOWPAYMENTS_LIVE_BASE_URL],
    [NOWPAYMENTS_SANDBOX_BASE_URL, NOWPAYMENTS_SANDBOX_BASE_URL],
    ['https://api-sandbox.nowpayments.io/v1/', NOWPAYMENTS_SANDBOX_BASE_URL],
  ])('accepts %p', (input, expected) => {
    expect(validateEnvironment(base(input)).NOWPAYMENTS_BASE_URL).toBe(
      expected,
    );
  });

  it.each([
    'http://api-sandbox.nowpayments.io/v1',
    'https://evil.example/v1',
    'https://api.nowpayments.io.evil.example/v1',
    'https://api.nowpayments.io/v2',
    'https://api.nowpayments.io@evil.example/v1',
    'https://169.254.169.254/v1',
  ])('rejects %p', (input) => {
    expect(() => validateEnvironment(base(input))).toThrow(
      /NOWPAYMENTS_BASE_URL/,
    );
  });
});
