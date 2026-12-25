export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
}

/** Error carrying the HTTP-ish status so the retry layer can detect 429s. */
export class EmailProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<void>;
}

export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');
