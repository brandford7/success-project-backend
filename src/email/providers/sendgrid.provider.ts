import * as sgMail from '@sendgrid/mail';
import {
  EmailMessage,
  EmailProvider,
  EmailProviderError,
} from './email-provider.interface';

/** Optional fallback provider, selected with EMAIL_PROVIDER=sendgrid. */
export class SendGridProvider implements EmailProvider {
  readonly name = 'sendgrid';

  constructor(
    apiKey: string,
    private readonly fromEmail: string,
    private readonly fromName: string,
  ) {
    sgMail.setApiKey(apiKey);
  }

  async send(message: EmailMessage): Promise<void> {
    try {
      await sgMail.send({
        to: message.to,
        from: { email: this.fromEmail, name: this.fromName },
        subject: message.subject,
        html: message.html,
      });
    } catch (error: unknown) {
      const status = (error as { code?: number }).code;
      throw new EmailProviderError(
        error instanceof Error ? error.message : 'SendGrid send failed',
        typeof status === 'number' ? status : undefined,
      );
    }
  }
}
