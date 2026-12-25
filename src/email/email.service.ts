import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfigService } from '../config/app-config.service';
import {
  EmailMessage,
  EmailProvider,
  EmailProviderError,
} from './providers/email-provider.interface';
import { LogProvider } from './providers/log.provider';
import { ResendProvider } from './providers/resend.provider';
import { SendGridProvider } from './providers/sendgrid.provider';
import { BRAND_NAME, RESPONSIBLE_GAMBLING_NOTE } from '../common/brand';

/**
 * 'high' = transactional mail a user is waiting on (reset, verification,
 * welcome, VIP receipt). 'low' = bulk/background mail (renewal and expiry
 * reminders), which is the first thing dropped when the daily quota runs low.
 */
export type EmailPriority = 'high' | 'low';

/** Share of the daily quota reserved for 'high' priority mail. */
const HIGH_PRIORITY_RESERVE = 0.2;

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly provider: EmailProvider;

  // Serialises every send through a single chain so bulk callers can never
  // burst past the provider's rate limit (Resend free tier: ~2 req/s).
  private queue: Promise<void> = Promise.resolve();
  private lastSentAt = 0;
  private quotaDay = '';
  private sentToday = 0;

  constructor(
    private readonly configService: ConfigService,
    private readonly appConfig: AppConfigService,
  ) {
    this.provider = this.createProvider();
    this.logger.log(`Email provider: ${this.provider.name}`);
  }

  private createProvider(): EmailProvider {
    const cfg = this.appConfig.email;
    if (cfg.provider === 'sendgrid') {
      const key = this.appConfig.sendgrid.apiKey;
      if (key) return new SendGridProvider(key, cfg.fromEmail, cfg.fromName);
      this.logger.warn('EMAIL_PROVIDER=sendgrid but SENDGRID_API_KEY is unset');
    } else if (cfg.resendApiKey) {
      return new ResendProvider(
        cfg.resendApiKey,
        `${cfg.fromName} <${cfg.fromEmail}>`,
      );
    } else {
      this.logger.warn('RESEND_API_KEY is unset');
    }
    this.logger.warn(
      'No email provider key found - emails will be logged only',
    );
    return new LogProvider();
  }

  /**
   * One shared, inline-styled layout for every email: brand header, body,
   * and a footer with the responsible-gambling note (18+, no guarantees).
   */
  private layout(heading: string, body: string, accent = '#0f766e'): string {
    return `
      <!DOCTYPE html>
      <html>
        <head><meta charset="utf-8"><title>${BRAND_NAME}</title></head>
        <body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;line-height:1.6;color:#1f2937;">
          <div style="max-width:600px;margin:0 auto;padding:24px;">
            <div style="background:${accent};color:#ffffff;padding:24px 28px;border-radius:8px 8px 0 0;">
              <div style="font-size:13px;letter-spacing:0.02em;opacity:0.9;">${BRAND_NAME}</div>
              <h1 style="margin:6px 0 0;font-size:22px;">${heading}</h1>
            </div>
            <div style="background:#ffffff;padding:28px;border-radius:0 0 8px 8px;">
              ${body}
            </div>
            <div style="text-align:center;margin-top:20px;color:#6b7280;font-size:12px;">
              <p style="margin:0 0 6px;">${RESPONSIBLE_GAMBLING_NOTE}</p>
              <p style="margin:0;">&copy; ${new Date().getFullYear()} ${BRAND_NAME}. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `;
  }

  private button(href: string, label: string, color = '#0f766e'): string {
    return `<p style="text-align:center;margin:24px 0;"><a href="${href}" style="display:inline-block;background:${color};color:#ffffff;padding:12px 28px;text-decoration:none;border-radius:6px;font-weight:bold;">${label}</a></p>`;
  }

  async sendPasswordResetEmail(to: string, resetToken: string): Promise<void> {
    const resetUrl = `${this.configService.get('FRONTEND_URL')}/auth/reset-password?token=${resetToken}`;
    const subject = `Reset your ${BRAND_NAME} password`;
    const html = this.layout(
      'Reset your password',
      `<p>Hi there,</p>
       <p>We received a request to reset the password for your ${BRAND_NAME} account. Use the button below to choose a new one:</p>
       ${this.button(resetUrl, 'Reset password')}
       <p>Or copy and paste this link into your browser:</p>
       <p style="word-break:break-all;color:#0f766e;">${resetUrl}</p>
       <p><strong>This link expires in 1 hour.</strong></p>
       <p>If you didn't request a password reset, you can safely ignore this email.</p>`,
    );
    await this.sendEmail(to, subject, html);
  }

  async sendWelcomeEmail(to: string, name?: string): Promise<void> {
    const subject = `Welcome to ${BRAND_NAME}`;
    const html = this.layout(
      `Welcome to ${BRAND_NAME}`,
      `<p>Hi ${name || 'there'},</p>
       <p>Thanks for joining ${BRAND_NAME}. You can now browse our free football tips, follow the track record and make your own predictions.</p>
       ${this.button(`${this.configService.get('FRONTEND_URL')}/tips`, 'View tips')}
       <p>Enjoy the football, and please play responsibly.</p>`,
    );
    await this.sendEmail(to, subject, html);
  }

  async sendVipUpgradeEmail(to: string, duration: number): Promise<void> {
    const subject = `Your ${BRAND_NAME} VIP access is active`;
    const html = this.layout(
      'VIP access activated',
      `<p>Your VIP subscription is active for <strong>${duration} days</strong>.</p>
       <p>You now have access to:</p>
       <ul>
         <li>VIP tips</li>
         <li>Detailed match analysis</li>
       </ul>
       ${this.button(`${this.configService.get('FRONTEND_URL')}/tips/vip`, 'View VIP tips', '#b45309')}`,
      '#b45309',
    );
    await this.sendEmail(to, subject, html);
  }

  async sendEmailVerification(to: string, verifyToken: string): Promise<void> {
    const verifyUrl = `${this.configService.get('FRONTEND_URL')}/auth/verify-email?token=${verifyToken}`;
    const subject = `Verify your email for ${BRAND_NAME}`;
    const html = this.layout(
      'Verify your email',
      `<p>Please confirm this is your email address:</p>
       ${this.button(verifyUrl, 'Verify email')}
       <p>Or copy and paste this link into your browser:</p>
       <p style="word-break:break-all;color:#0f766e;">${verifyUrl}</p>
       <p><strong>This link expires in 24 hours.</strong></p>`,
    );
    await this.sendEmail(to, subject, html);
  }

  async sendSubscriptionRenewalReminder(
    to: string,
    planName: string,
    expiresAt: Date,
  ): Promise<void> {
    const subject = `Your ${BRAND_NAME} VIP subscription ends soon`;
    const html = this.layout(
      `Your ${planName} subscription ends soon`,
      `<p>Your VIP access ends on <strong>${expiresAt.toDateString()}</strong>.</p>
       <p>If you'd like to keep VIP access, you can renew from the plans page.</p>
       ${this.button(`${this.configService.get('FRONTEND_URL')}/vip/pricing`, 'View plans')}`,
    );
    await this.sendEmail(to, subject, html, 'low');
  }

  async sendSubscriptionExpiredEmail(
    to: string,
    planName: string,
  ): Promise<void> {
    const subject = `Your ${BRAND_NAME} VIP subscription has ended`;
    const html = this.layout(
      `Your ${planName} subscription has ended`,
      `<p>Your VIP access has ended. Free tips remain available, and plans are there whenever you want them.</p>
       ${this.button(`${this.configService.get('FRONTEND_URL')}/vip/pricing`, 'View plans')}`,
    );
    await this.sendEmail(to, subject, html, 'low');
  }

  private async sendEmail(
    to: string,
    subject: string,
    html: string,
    priority: EmailPriority = 'high',
  ): Promise<void> {
    const message: EmailMessage = { to, subject, html };
    const run = () => this.deliver(message, priority);
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async deliver(
    message: EmailMessage,
    priority: EmailPriority,
  ): Promise<void> {
    this.rollQuotaDay();
    const { dailyLimit, minIntervalMs, maxRetries } = this.appConfig.email;

    if (priority === 'low') {
      const lowCap = Math.floor(dailyLimit * (1 - HIGH_PRIORITY_RESERVE));
      if (this.sentToday >= lowCap) {
        this.logger.warn(
          `Daily email budget (${this.sentToday}/${dailyLimit}) reached - dropping low-priority mail "${message.subject}"`,
        );
        return;
      }
    } else if (this.sentToday >= dailyLimit) {
      this.logger.warn(
        `Daily email limit (${dailyLimit}) exceeded; sending anyway`,
      );
    }

    const wait = this.lastSentAt + minIntervalMs - Date.now();
    if (wait > 0) await this.sleep(wait);

    for (let attempt = 0; ; attempt++) {
      try {
        await this.provider.send(message);
        this.lastSentAt = Date.now();
        this.sentToday++;
        return;
      } catch (error: unknown) {
        const status =
          error instanceof EmailProviderError ? error.status : undefined;
        const retryable =
          status === 429 || (status !== undefined && status >= 500);
        if (!retryable || attempt >= maxRetries) {
          this.logger.error(
            `Failed to send email via ${this.provider.name} (status ${status ?? 'n/a'}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          throw error;
        }
        const retryAfter =
          error instanceof EmailProviderError ? error.retryAfterMs : undefined;
        const backoff =
          retryAfter ??
          Math.min(30_000, 1000 * 2 ** attempt) +
            Math.floor(Math.random() * 250);
        this.logger.warn(
          `Email provider returned ${status}; retry ${attempt + 1}/${maxRetries} in ${backoff}ms`,
        );
        await this.sleep(backoff);
      }
    }
  }

  private rollQuotaDay(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.quotaDay) {
      this.quotaDay = today;
      this.sentToday = 0;
    }
  }

  /** Overridable in tests so backoff doesn't slow the suite. */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
