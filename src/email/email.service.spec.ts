import { EmailService } from './email.service';
import {
  EmailProvider,
  EmailProviderError,
} from './providers/email-provider.interface';

interface Opts {
  provider?: 'resend' | 'sendgrid';
  resendApiKey?: string;
  sendgridKey?: string;
  dailyLimit?: number;
  maxRetries?: number;
  minIntervalMs?: number;
  logoUrl?: string;
}

function build(opts: Opts = {}) {
  const appConfig: any = {
    email: {
      provider: opts.provider ?? 'resend',
      resendApiKey: opts.resendApiKey,
      fromEmail: 'onboarding@resend.dev',
      fromName: 'Success Secrets Bet',
      logoUrl: opts.logoUrl,
      minIntervalMs: opts.minIntervalMs ?? 0,
      dailyLimit: opts.dailyLimit ?? 100,
      maxRetries: opts.maxRetries ?? 3,
    },
    sendgrid: { apiKey: opts.sendgridKey },
  };
  const configService: any = { get: () => 'http://frontend.test' };
  const service = new EmailService(configService, appConfig);
  const sleep = jest
    .spyOn(service as any, 'sleep')
    .mockResolvedValue(undefined);
  const send = jest.fn().mockResolvedValue(undefined);
  const fake: EmailProvider = { name: 'fake', send };
  (service as any).provider = fake;
  return { service, send, sleep };
}

describe('EmailService', () => {
  describe('responsible-gambling footer', () => {
    it('uses the international note with links to Gambling Therapy and the site help page', async () => {
      const { service, send } = build();
      await service.sendWelcomeEmail('a@b.com', 'Ama');
      const html: string = send.mock.calls[0][0].html;
      expect(html).toContain('href="https://www.gamblingtherapy.org"');
      expect(html).toContain('href="http://frontend.test/responsible-gambling"');
      expect(html).not.toMatch(/begambleaware/i);
    });
  });

  describe('brand header', () => {
    it('shows the logo and the site name in every email when a logo URL is set', async () => {
      const { service, send } = build({
        logoUrl: 'https://successsecretbet.com/android-chrome-192x192.png',
      });
      await service.sendWelcomeEmail('a@b.com', 'Ama');
      await service.sendPasswordResetEmail('a@b.com', 'tok');
      for (const [msg] of send.mock.calls) {
        expect(msg.html).toContain(
          '<img src="https://successsecretbet.com/android-chrome-192x192.png"',
        );
        expect(msg.html).toContain('alt="Success Secrets Bet logo"');
        expect(msg.html).toContain('>Success Secrets Bet</td>');
        expect(msg.html).toContain('#1b2a62'); // brand navy, not the old teal
        expect(msg.html).not.toContain('#0f766e');
      }
    });

    it('keeps the site name but leaves out the image when no public logo URL exists', async () => {
      const { service, send } = build();
      await service.sendWelcomeEmail('a@b.com');
      const html = send.mock.calls[0][0].html;
      expect(html).not.toContain('<img');
      expect(html).toContain('>Success Secrets Bet</td>');
    });
  });

  describe('provider selection', () => {
    const name = (s: EmailService) => (s as any).provider.name;

    it('uses Resend when a key is configured', () => {
      const s = new EmailService(
        { get: () => '' } as any,
        {
          email: {
            provider: 'resend',
            resendApiKey: 're_test_key',
            fromEmail: 'a@b.co',
            fromName: 'X',
          },
          sendgrid: {},
        } as any,
      );
      expect(name(s)).toBe('resend');
    });

    it('falls back to log-only when no key is set', () => {
      const s = new EmailService(
        { get: () => '' } as any,
        {
          email: { provider: 'resend', fromEmail: 'a@b.co', fromName: 'X' },
          sendgrid: {},
        } as any,
      );
      expect(name(s)).toBe('log');
    });

    it('uses SendGrid only when explicitly selected and keyed', () => {
      const s = new EmailService(
        { get: () => '' } as any,
        {
          email: { provider: 'sendgrid', fromEmail: 'a@b.co', fromName: 'X' },
          sendgrid: { apiKey: 'SG.fake' },
        } as any,
      );
      expect(name(s)).toBe('sendgrid');
    });
  });

  describe('templates', () => {
    it('keeps every existing email method working through the provider', async () => {
      const { service, send } = build();
      await service.sendPasswordResetEmail('u@x.co', 'tok');
      await service.sendWelcomeEmail('u@x.co', 'U');
      await service.sendVipUpgradeEmail('u@x.co', 30);
      await service.sendEmailVerification('u@x.co', 'vtok');
      await service.sendSubscriptionRenewalReminder(
        'u@x.co',
        'Monthly',
        new Date(),
      );
      await service.sendSubscriptionExpiredEmail('u@x.co', 'Monthly');
      expect(send).toHaveBeenCalledTimes(6);
      const reset = send.mock.calls[0][0];
      expect(reset.html).toContain('/auth/reset-password?token=tok');
      expect(send.mock.calls[3][0].html).toContain(
        '/auth/verify-email?token=vtok',
      );
    });
  });

  describe('rate-limit handling', () => {
    it('retries with backoff on 429 and then succeeds', async () => {
      const { service, send, sleep } = build();
      send
        .mockRejectedValueOnce(new EmailProviderError('slow down', 429))
        .mockRejectedValueOnce(new EmailProviderError('slow down', 429))
        .mockResolvedValueOnce(undefined);
      await service.sendWelcomeEmail('u@x.co');
      expect(send).toHaveBeenCalledTimes(3);
      const delays = sleep.mock.calls.map((c) => c[0] as number);
      expect(delays.length).toBe(2);
      expect(delays[1]).toBeGreaterThan(delays[0] - 250); // exponential-ish
    });

    it('gives up after maxRetries', async () => {
      const { service, send } = build({ maxRetries: 2 });
      send.mockRejectedValue(new EmailProviderError('slow down', 429));
      await expect(service.sendWelcomeEmail('u@x.co')).rejects.toBeInstanceOf(
        EmailProviderError,
      );
      expect(send).toHaveBeenCalledTimes(3); // 1 try + 2 retries
    });

    it('does not retry non-retryable errors (e.g. 422 invalid address)', async () => {
      const { service, send } = build();
      send.mockRejectedValue(new EmailProviderError('bad to', 422));
      await expect(service.sendWelcomeEmail('u@x.co')).rejects.toBeDefined();
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  describe('throttling & quota', () => {
    it('spaces sends by the minimum interval instead of bursting', async () => {
      const { service, send, sleep } = build({ minIntervalMs: 500 });
      await Promise.all([
        service.sendWelcomeEmail('a@x.co'),
        service.sendWelcomeEmail('b@x.co'),
        service.sendWelcomeEmail('c@x.co'),
      ]);
      expect(send).toHaveBeenCalledTimes(3);
      // 2nd and 3rd sends had to wait for the interval.
      expect(sleep).toHaveBeenCalled();
    });

    it('serialises concurrent sends (never two in flight)', async () => {
      const { service, send } = build();
      let inFlight = 0;
      let maxInFlight = 0;
      send.mockImplementation(async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setImmediate(r));
        inFlight--;
      });
      await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          service.sendWelcomeEmail(`u${i}@x.co`),
        ),
      );
      expect(maxInFlight).toBe(1);
    });

    it('drops low-priority reminders once 80% of the daily budget is used, but still sends transactional mail', async () => {
      const { service, send } = build({ dailyLimit: 10 });
      // burn the 8-message low-priority budget with transactional mail
      for (let i = 0; i < 8; i++) await service.sendWelcomeEmail('u@x.co');
      send.mockClear();

      await service.sendSubscriptionRenewalReminder(
        'u@x.co',
        'Monthly',
        new Date(),
      ); // low -> dropped
      expect(send).not.toHaveBeenCalled();

      await service.sendPasswordResetEmail('u@x.co', 'tok'); // high -> sent
      expect(send).toHaveBeenCalledTimes(1);
    });
  });
});
