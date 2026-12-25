import { PushSenderService, WebPushClient } from './push-sender.service';
import { copy } from './notification-copy';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import webpush = require('web-push');

const keys = webpush.generateVAPIDKeys(); // throwaway pair, local only, never printed
const payload = copy.test().payload;
const options = copy.test().options;
const target = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/x',
  p256dh: 'p',
  auth: 'a',
};

function build(
  vapid: { publicKey?: string; privateKey?: string; subject?: string },
  client?: Partial<WebPushClient>,
  enc: string | undefined = 'e'.repeat(40),
) {
  const fake = {
    sendNotification: jest.fn().mockResolvedValue({ statusCode: 201 }),
    ...client,
  } as unknown as WebPushClient & { sendNotification: jest.Mock };
  const service = new PushSenderService(
    { vapid, pushEncryptionKey: enc } as any,
    fake,
  );
  jest.spyOn(service as any, 'sleep').mockResolvedValue(undefined);
  service.onModuleInit();
  return { service, fake };
}

const good = {
  publicKey: keys.publicKey,
  privateKey: keys.privateKey,
  subject: 'mailto:ops@example.com',
};
const httpErr = (statusCode: number, headers?: Record<string, string>) =>
  Object.assign(new Error('push error'), { statusCode, headers });

describe('PushSenderService: disabled mode (never crashes startup)', () => {
  it.each([
    ['nothing configured', {}],
    ['only the public key', { publicKey: keys.publicKey }],
    [
      'missing subject',
      { publicKey: keys.publicKey, privateKey: keys.privateKey },
    ],
    ['bad subject', { ...good, subject: 'ops@example.com' }],
    ['malformed keys', { ...good, privateKey: 'not-a-key' }],
    [
      'swapped keys',
      { ...good, publicKey: keys.privateKey, privateKey: keys.publicKey },
    ],
    [
      'REAL keys that do not MATCH (public from one pair, private from another)',
      { ...good, publicKey: webpush.generateVAPIDKeys().publicKey },
    ],
  ])('%s -> disabled, no network, no throw', async (_n, vapid) => {
    const { service, fake } = build(vapid);
    expect(service.enabled).toBe(false);
    expect(service.publicKey).toBeNull();
    await expect(service.send(target, payload, options)).resolves.toEqual({
      ok: false,
      gone: false,
    });
    expect(fake.sendNotification).not.toHaveBeenCalled();
  });

  it('logs the disabled notice once at startup, not per send', () => {
    const { service } = build({});
    const warn = jest.spyOn((service as any).logger, 'warn');
    void service.send(target, payload, options);
    void service.send(target, payload, options);
    expect(warn).not.toHaveBeenCalled();
  });

  it('never leaks the private key in the public key accessor', () => {
    const { service } = build(good);
    expect(service.enabled).toBe(true);
    expect(service.publicKey).toBe(keys.publicKey);
    expect(JSON.stringify(service.publicKey)).not.toContain(keys.privateKey);
  });
});

describe('PushSenderService: sending', () => {
  it('passes TTL, urgency and VAPID details to the library', async () => {
    const { service, fake } = build(good);
    await expect(service.send(target, payload, options)).resolves.toEqual({
      ok: true,
    });
    const [sub, body, opts] = fake.sendNotification.mock.calls[0];
    expect(sub.endpoint).toBe(target.endpoint);
    expect(JSON.parse(body).type).toBe('test');
    expect(opts.TTL).toBe(300);
    expect(opts.urgency).toBe('high');
    expect(opts.vapidDetails.subject).toBe('mailto:ops@example.com');
  });

  it.each([404, 410])(
    'HTTP %i -> reported as gone, no retry',
    async (status) => {
      const { service, fake } = build(good, {
        sendNotification: jest.fn().mockRejectedValue(httpErr(status)),
      });
      await expect(service.send(target, payload, options)).resolves.toEqual({
        ok: false,
        gone: true,
        status,
      });
      expect(fake.sendNotification).toHaveBeenCalledTimes(1);
    },
  );

  it.each([429, 500, 502, 503])(
    'HTTP %i is retried with backoff, bounded to 3 attempts',
    async (status) => {
      const { service, fake } = build(good, {
        sendNotification: jest.fn().mockRejectedValue(httpErr(status)),
      });
      const res = await service.send(target, payload, options);
      expect(res).toEqual({ ok: false, gone: false, status });
      expect(fake.sendNotification).toHaveBeenCalledTimes(3);
      expect((service as any).sleep).toHaveBeenCalledTimes(2);
    },
  );

  it('recovers when a retry succeeds', async () => {
    const send = jest
      .fn()
      .mockRejectedValueOnce(httpErr(503))
      .mockResolvedValueOnce({});
    const { service } = build(good, { sendNotification: send });
    await expect(service.send(target, payload, options)).resolves.toEqual({
      ok: true,
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('honours Retry-After (capped) on 429', async () => {
    const send = jest
      .fn()
      .mockRejectedValueOnce(httpErr(429, { 'retry-after': '3' }))
      .mockResolvedValueOnce({});
    const { service } = build(good, { sendNotification: send });
    await service.send(target, payload, options);
    expect((service as any).sleep).toHaveBeenCalledWith(3000);
    const huge = jest
      .fn()
      .mockRejectedValueOnce(httpErr(429, { 'retry-after': '99999' }))
      .mockResolvedValueOnce({});
    const b = build(good, { sendNotification: huge });
    await b.service.send(target, payload, options);
    expect((b.service as any).sleep.mock.calls[0][0]).toBeLessThanOrEqual(
      10_000,
    );
  });

  it.each([400, 401, 403, 413])(
    'HTTP %i is not retried (the request itself is wrong)',
    async (status) => {
      const { service, fake } = build(good, {
        sendNotification: jest.fn().mockRejectedValue(httpErr(status)),
      });
      await expect(service.send(target, payload, options)).resolves.toEqual({
        ok: false,
        gone: false,
        status,
        rejected: true,
      });
      expect(fake.sendNotification).toHaveBeenCalledTimes(1);
    },
  );

  it('retries network errors (no status) a bounded number of times', async () => {
    const send = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' }),
      );
    const { service } = build(good, { sendNotification: send });
    const res = await service.send(target, payload, options);
    expect(res.ok).toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('refuses an oversized payload without calling the push service', async () => {
    const { service, fake } = build(good);
    const big = { ...payload, body: 'x'.repeat(4000) };
    await expect(service.send(target, big, options)).resolves.toMatchObject({
      ok: false,
      status: 413,
    });
    expect(fake.sendNotification).not.toHaveBeenCalled();
  });

  it('never logs endpoints or payload text on failure', async () => {
    const { service } = build(good, {
      sendNotification: jest.fn().mockRejectedValue(httpErr(401)),
    });
    const err = jest.spyOn((service as any).logger, 'error');
    await service.send(target, payload, options);
    expect(JSON.stringify(err.mock.calls)).not.toContain('fcm.googleapis.com');
    expect(JSON.stringify(err.mock.calls)).not.toContain(payload.body);
  });
});

describe('PushSenderService: bounded concurrency', () => {
  it('never has more than 5 requests in flight, however many are queued', async () => {
    let inFlight = 0;
    let max = 0;
    const send = jest.fn().mockImplementation(async () => {
      inFlight++;
      max = Math.max(max, inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight--;
      return {};
    });
    const { service } = build(good, { sendNotification: send });
    const results = await Promise.all(
      Array.from({ length: 40 }, () => service.send(target, payload, options)),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(send).toHaveBeenCalledTimes(40);
    expect(max).toBeLessThanOrEqual(5);
    expect(max).toBeGreaterThan(1); // it does run in parallel
  });

  it('releases its slot even when a send fails (no deadlock)', async () => {
    const send = jest.fn().mockRejectedValue(httpErr(410));
    const { service } = build(good, { sendNotification: send });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => service.send(target, payload, options)),
    );
    expect(results.every((r) => !r.ok)).toBe(true);
    await expect(service.send(target, payload, options)).resolves.toMatchObject(
      { gone: true },
    );
  });
});

describe('PushSenderService: boot-time key verification', () => {
  it('enables only when the public key really is the private key public half', () => {
    expect(build(good).service.enabled).toBe(true);
    const other = webpush.generateVAPIDKeys();
    expect(build({ ...good, publicKey: other.publicKey }).service.enabled).toBe(
      false,
    );
    expect(
      build({ ...good, privateKey: other.privateKey }).service.enabled,
    ).toBe(false);
  });

  it('logs a LOUD error (not a quiet warning) for a mismatched pair', () => {
    const other = webpush.generateVAPIDKeys();
    const service = new PushSenderService(
      {
        vapid: { ...good, publicKey: other.publicKey },
        pushEncryptionKey: 'e'.repeat(40),
      } as any,
      { sendNotification: jest.fn() },
    );
    const err = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => undefined);
    service.onModuleInit();
    expect(err).toHaveBeenCalledWith(
      expect.stringMatching(/DISABLED.*does not match/),
    );
  });

  it('is disabled (with an error) when PUSH_ENCRYPTION_KEY is missing', () => {
    const { service } = build(good, undefined, '');
    expect(service.enabled).toBe(false);
  });

  it('401/403 alerts are rate limited and say subscriptions are NOT revoked', async () => {
    const { service } = build(good, {
      sendNotification: jest.fn().mockRejectedValue(httpErr(401)),
    });
    const err = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => undefined);
    await service.send(target, payload, options);
    await service.send(target, payload, options);
    await service.send(target, payload, options);
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toMatch(/NOT being revoked/);
  });
});
