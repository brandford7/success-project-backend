import { Logger } from '@nestjs/common';
import { EmailMessage, EmailProvider } from './email-provider.interface';

/** No API key configured: log metadata only (never the body, which may hold tokens). */
export class LogProvider implements EmailProvider {
  readonly name = 'log';
  private readonly logger = new Logger('EmailLog');

  send(message: EmailMessage): Promise<void> {
    this.logger.log(
      `[no provider configured] to=${message.to} subject="${message.subject}"`,
    );
    return Promise.resolve();
  }
}
