import { Resend } from 'resend';
import {
  EmailMessage,
  EmailProvider,
  EmailProviderError,
} from './email-provider.interface';

export class ResendProvider implements EmailProvider {
  readonly name = 'resend';
  private readonly client: Resend;

  constructor(
    apiKey: string,
    private readonly from: string,
  ) {
    this.client = new Resend(apiKey);
  }

  async send(message: EmailMessage): Promise<void> {
    const { error } = await this.client.emails.send({
      from: this.from,
      to: message.to,
      subject: message.subject,
      html: message.html,
    });

    if (error) {
      const e = error as { message?: string; statusCode?: number | null };
      throw new EmailProviderError(
        e.message ?? 'Resend send failed',
        e.statusCode ?? undefined,
      );
    }
  }
}
