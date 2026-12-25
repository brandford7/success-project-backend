import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createECDH } from 'crypto';
import { AppConfigService } from '../config/app-config.service';
import type { PushPayload, SendOptions } from './notification-copy';

/** Injection token for the web-push library (replaced by a fake in tests). */
export const WEB_PUSH_CLIENT = Symbol('WEB_PUSH_CLIENT');

export interface WebPushClient {
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      TTL: number;
      urgency: SendOptions['urgency'];
      topic?: string;
      timeout: number;
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
    },
  ): Promise<unknown>;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type SendOutcome =
  /** Accepted by the push service (it will deliver when the device is online). */
  | { ok: true }
  /** 404/410: the subscription no longer exists. Caller must revoke it. */
  | { ok: false; gone: true; status: number }
  /** Any other failure after bounded retries (or a non-retryable rejection). */
  | {
      ok: false;
      gone: false;
      status?: number;
      /**
       * The push service rejected OUR request (400/401/403/413 or an oversized
       * payload). That is a credentials/payload problem, not evidence the
       * device is dead, so callers must not count it against the device.
       */
      rejected?: boolean;
    };

const MAX_CONCURRENCY = 5;
const MAX_ATTEMPTS = 3;
const MAX_BODY_BYTES = 3500; // push services cap at ~4 KB incl. encryption overhead
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 10_000;

/**
 * The only component that talks to push services.
 *
 * - **Disabled mode**: if VAPID is unset or invalid the service logs ONCE and
 *   every `send` resolves to a failure without any network I/O. Startup never
 *   fails because of push configuration.
 * - **Bounded concurrency**: at most MAX_CONCURRENCY requests in flight
 *   process-wide, so a broadcast to thousands of devices cannot exhaust
 *   sockets/memory; excess work queues in-process.
 * - **Bounded retries**: 429 / 5xx / network errors are retried up to
 *   MAX_ATTEMPTS with exponential backoff + jitter (honouring Retry-After,
 *   capped). 404/410 are terminal and reported as `gone`.
 * - Never logs endpoints, keys or payload bodies.
 */
@Injectable()
export class PushSenderService implements OnModuleInit {
  private readonly logger = new Logger(PushSenderService.name);
  private vapid: {
    subject: string;
    publicKey: string;
    privateKey: string;
  } | null = null;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly config: AppConfigService,
    @Inject(WEB_PUSH_CLIENT) private readonly client: WebPushClient,
  ) {}

  onModuleInit(): void {
    this.vapid = this.resolveVapid();
  }

  get enabled(): boolean {
    return this.vapid !== null;
  }

  get publicKey(): string | null {
    return this.vapid?.publicKey ?? null;
  }

  private resolveVapid() {
    const { publicKey, privateKey, subject } = this.config.vapid;

    if (!publicKey && !privateKey && !subject) {
      this.logger.warn(
        'Web push is DISABLED: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT are not set.',
      );
      return null;
    }
    if (!publicKey || !privateKey || !subject) {
      this.logger.warn(
        'Web push is DISABLED: VAPID configuration is incomplete (all three of VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT are required).',
      );
      return null;
    }
    if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) {
      this.logger.warn(
        'Web push is DISABLED: VAPID_SUBJECT must be a mailto: address or an https URL.',
      );
      return null;
    }
    if (!this.config.pushEncryptionKey) {
      this.logger.error(
        'Web push is DISABLED: PUSH_ENCRYPTION_KEY is required (>= 32 chars) to store subscriptions encrypted. ' +
          'Generate one with `openssl rand -base64 48`.',
      );
      return null;
    }
    try {
      // Format AND pair check: the public key must be the one derived from the
      // private key. A mismatched pair makes every push service answer 401/403.
      validateVapidKeys(publicKey, privateKey);
    } catch (e) {
      this.logger.error(
        `Web push is DISABLED: VAPID keys are invalid (${e instanceof Error ? e.message : 'unknown'}). ` +
          'Generate a matching pair with `npx web-push generate-vapid-keys`.',
      );
      return null;
    }
    this.logger.log('Web push enabled.');
    return { subject, publicKey, privateKey };
  }

  /** Sends one payload to one device, with concurrency limit and bounded retries. */
  async send(
    target: PushTarget,
    payload: PushPayload,
    options: SendOptions,
    topic?: string,
  ): Promise<SendOutcome> {
    const vapid = this.vapid;
    if (!vapid) return { ok: false, gone: false };

    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
      this.logger.error('Refusing to send an oversized push payload');
      return { ok: false, gone: false, status: 413, rejected: true };
    }

    await this.acquire();
    try {
      return await this.sendWithRetry(target, body, options, topic, vapid);
    } finally {
      this.release();
    }
  }

  private async sendWithRetry(
    target: PushTarget,
    body: string,
    options: SendOptions,
    topic: string | undefined,
    vapid: { subject: string; publicKey: string; privateKey: string },
  ): Promise<SendOutcome> {
    let lastStatus: number | undefined;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        await this.client.sendNotification(
          {
            endpoint: target.endpoint,
            keys: { p256dh: target.p256dh, auth: target.auth },
          },
          body,
          {
            TTL: options.ttl,
            urgency: options.urgency,
            ...(topic ? { topic } : {}),
            timeout: REQUEST_TIMEOUT_MS,
            vapidDetails: vapid,
          },
        );
        return { ok: true };
      } catch (error: unknown) {
        const status = (error as { statusCode?: number }).statusCode;
        lastStatus = status;

        if (status === 404 || status === 410) {
          return { ok: false, gone: true, status };
        }

        // 400/401/403/413 etc: the request itself is wrong; retrying won't help.
        const retryable =
          status === undefined ||
          status === 429 ||
          (status >= 500 && status < 600);
        if (!retryable) {
          if (status === 401 || status === 403) {
            // Usually a VAPID key/subject problem: an operator alert,
            // rate-limited, and explicitly NOT a reason to touch the device.
            this.logRejection(status);
          }
          return { ok: false, gone: false, status, rejected: true };
        }
        if (attempt === MAX_ATTEMPTS) break;

        await this.sleep(backoffMs(attempt, retryAfterMs(error)));
      }
    }
    return { ok: false, gone: false, status: lastStatus };
  }

  private lastRejectionLogAt = 0;

  /** Credential rejections are an operator problem: log loudly, but at most once a minute. */
  private logRejection(status: number): void {
    const now = Date.now();
    if (now - this.lastRejectionLogAt < 60_000) return;
    this.lastRejectionLogAt = now;
    this.logger.error(
      `ALERT: a push service rejected our VAPID credentials (HTTP ${status}). ` +
        'Subscriptions are NOT being revoked. Check VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT on every instance.',
    );
  }

  // --- tiny semaphore ---------------------------------------------------------

  private acquire(): Promise<void> {
    if (this.active < MAX_CONCURRENCY) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next)
      next(); // hand the slot straight to the next waiter
    else this.active--;
  }

  /** Overridable in tests so backoff doesn't slow the suite. */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

function backoffMs(attempt: number, retryAfter: number | undefined): number {
  if (retryAfter !== undefined) return Math.min(retryAfter, MAX_BACKOFF_MS);
  const base = Math.min(500 * 2 ** (attempt - 1), MAX_BACKOFF_MS);
  return base + Math.floor(Math.random() * 250);
}

function retryAfterMs(error: unknown): number | undefined {
  const headers = (error as { headers?: Record<string, string | string[]> })
    .headers;
  const raw = headers?.['retry-after'] ?? headers?.['Retry-After'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

/** VAPID keys are url-safe base64: 65-byte uncompressed P-256 public, 32-byte private. */
export function validateVapidKeys(publicKey: string, privateKey: string): void {
  const pub = Buffer.from(publicKey, 'base64url');
  const priv = Buffer.from(privateKey, 'base64url');
  if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('bad public key');
  if (priv.length !== 32) throw new Error('bad private key');

  // Prove they are ONE key pair: derive the public key from the private key.
  const ecdh = createECDH('prime256v1');
  try {
    ecdh.setPrivateKey(priv);
  } catch {
    throw new Error('private key is not a valid P-256 key');
  }
  if (!ecdh.getPublicKey().equals(pub)) {
    throw new Error('public key does not match the private key');
  }
}
