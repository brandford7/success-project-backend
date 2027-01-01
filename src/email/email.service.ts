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
import { BRAND_NAME, responsibleGamblingFooterHtml } from '../common/brand';

/**
 * 'high' = transactional mail a user is waiting on (reset, verification,
 * welcome, VIP receipt). 'low' = bulk/background mail (renewal and expiry
 * reminders), which is the first thing dropped when the daily quota runs low.
 */
export type EmailPriority = 'high' | 'low';

/** Share of the daily quota reserved for 'high' priority mail. */
const HIGH_PRIORITY_RESERVE = 0.2;

/** Brand navy from the site palette ("Ink & Pitch" primary #1B2A62). */
const BRAND_INK = '#1b2a62';

/** "jane.doe@example.com" -> "j***@example.com" (HTML-safe characters only). */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  const domain = at >= 0 ? email.slice(at + 1) : '';
  const first = email.charAt(0);
  const safe = (s: string) => s.replace(/[^a-zA-Z0-9.\-_+]/g, '');
  return `${safe(first)}***@${safe(domain)}`;
}

/** Text from users or admins placed into an email body. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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
   * One shared, inline-styled layout for every email: a white header with the
   * site's logo and name, the heading and body, and a footer with the
   * responsible-gambling note. Table-based so it renders the same in Gmail,
   * Outlook and Apple Mail. The logo is skipped when there is no public https
   * URL for it (local development), and the name always shows.
   */
  private layout(heading: string, body: string): string {
    const logoUrl = this.appConfig.email.logoUrl;
    const logo = logoUrl
      ? `<td style="padding-right:12px;vertical-align:middle;"><img src="${logoUrl}" width="44" height="44" alt="${BRAND_NAME} logo" style="display:block;width:44px;height:44px;border-radius:8px;border:0;"></td>`
      : '';
    return `
      <!DOCTYPE html>
      <html>
        <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${BRAND_NAME}</title></head>
        <body style="margin:0;background:#f5f6fa;font-family:Arial,Helvetica,sans-serif;line-height:1.6;color:#0a1120;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6fa;">
            <tr><td align="center" style="padding:24px 12px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #d4dae7;border-radius:10px;">
                <tr><td style="padding:20px 28px;border-bottom:1px solid #d4dae7;">
                  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
                    ${logo}
                    <td style="vertical-align:middle;font-size:18px;font-weight:bold;color:${BRAND_INK};letter-spacing:0.01em;">${BRAND_NAME}</td>
                  </tr></table>
                </td></tr>
                <tr><td style="padding:28px;">
                  <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#0a1120;">${heading}</h1>
                  ${body}
                </td></tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;">
                <tr><td style="text-align:center;padding:18px 12px 0;color:#3a465e;font-size:12px;">
                  <p style="margin:0 0 6px;">${responsibleGamblingFooterHtml(this.configService.get<string>('FRONTEND_URL'))}</p>
                  <p style="margin:0;">&copy; ${new Date().getFullYear()} ${BRAND_NAME}. All rights reserved.</p>
                </td></tr>
              </table>
            </td></tr>
          </table>
        </body>
      </html>
    `;
  }

  private button(href: string, label: string, color = BRAND_INK): string {
    return `<p style="text-align:center;margin:24px 0;"><a href="${href}" style="display:inline-block;background:${color};color:#ffffff;padding:12px 28px;text-decoration:none;border-radius:8px;font-weight:bold;">${label}</a></p>`;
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
       <p style="word-break:break-all;color:${BRAND_INK};">${resetUrl}</p>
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
    );
    await this.sendEmail(to, subject, html);
  }

  /** Sign-up reward approved: the VIP days were added through the admin grant. */
  async sendRewardApprovedEmail(
    to: string,
    partnerName: string,
    days: number,
    vipEndsAt: Date,
  ): Promise<void> {
    const subject = `Your ${days} free VIP days are active`;
    const html = this.layout(
      `${days} VIP days added`,
      `<p>Thanks for joining ${escapeHtml(partnerName)} through ${BRAND_NAME}. We checked your account and added <strong>${days} days of VIP</strong> to your membership.</p>
       <p>Your VIP access now runs until <strong>${vipEndsAt.toUTCString().replace(/:\d\d GMT$/, ' GMT')}</strong>.</p>
       ${this.button(`${this.configService.get('FRONTEND_URL')}/tips/vip`, 'Open VIP tips', '#b45309')}
       <p>Tips can lose. Bet only what you can afford.</p>`,
    );
    await this.sendEmail(to, subject, html);
  }

  /** Sign-up reward rejected, with the admin's reason. */
  async sendRewardRejectedEmail(
    to: string,
    partnerName: string,
    reason: string,
  ): Promise<void> {
    const subject = `About your ${BRAND_NAME} VIP reward request`;
    const html = this.layout(
      'We could not approve your reward',
      `<p>We checked your ${escapeHtml(partnerName)} account ID and could not approve the 7 free VIP days.</p>
       <p><strong>Reason:</strong> ${escapeHtml(reason)}</p>
       <p>If you think this is a mistake, you can send a new request with the correct account ID.</p>
       ${this.button(`${this.configService.get('FRONTEND_URL')}/bookmakers/reward`, 'Reward details')}`,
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
       <p style="word-break:break-all;color:${BRAND_INK};">${verifyUrl}</p>
       <p><strong>This link expires in 24 hours.</strong></p>`,
    );
    await this.sendEmail(to, subject, html);
  }

  /**
   * Sent to the OLD verified address after the account email was switched to
   * a new one. The new address is masked so this mail never discloses it.
   */
  async sendEmailChangedNotice(to: string, newEmail: string): Promise<void> {
    const subject = `Your ${BRAND_NAME} account email was changed`;
    const html = this.layout(
      'Your account email was changed',
      `<p>The email address on your ${BRAND_NAME} account was changed to <strong>${maskEmail(newEmail)}</strong>. This address will no longer be used for sign-in, password resets or receipts.</p>
       <p>If you made this change, there is nothing else to do.</p>
       <p>If you did not, someone may know your password. Please contact us straight away so we can secure your account.</p>`,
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
