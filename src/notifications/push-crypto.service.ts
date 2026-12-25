import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import {
  CipherKeys,
  decrypt,
  deriveCurrentKey,
  deriveLegacyKey,
  encryptV2,
  hashEndpoint,
} from './push-cipher';

const BREAKER_THRESHOLD = 10; // decryption failures ...
const BREAKER_WINDOW_MS = 5 * 60_000; // ... within this window trip the breaker
const BREAKER_OPEN_MS = 10 * 60_000; // and keep it open this long
const LOG_EVERY_MS = 60_000;

/**
 * Encryption of push-subscription secrets at rest.
 *
 * New writes use `v2` (key from PUSH_ENCRYPTION_KEY, independent of VAPID).
 * Reads accept `v2` and, for rows written before that key existed, `v1`
 * (derived from VAPID_PRIVATE_KEY) so nothing breaks on upgrade.
 *
 * Decryption failures are an OPERATOR problem (wrong/rotated key on one
 * instance), never evidence that a device is dead. So the service:
 *  - never revokes a row because it cannot decrypt it;
 *  - logs a clear, rate-limited error;
 *  - runs a circuit breaker: after many failures it trips and push sending
 *    pauses with an ALERT log instead of churning through every row.
 */
@Injectable()
export class PushCryptoService {
  private readonly logger = new Logger(PushCryptoService.name);
  private keys: CipherKeys | null = null;
  private keysFor = '';
  private failures: number[] = [];
  private trippedUntil = 0;
  private lastLogAt = 0;

  constructor(private readonly config: AppConfigService) {}

  private getKeys(): CipherKeys {
    const cur = this.config.pushEncryptionKey;
    const legacy = this.config.vapid.privateKey;
    const fingerprint = `${cur ?? ''}|${legacy ?? ''}`;
    if (this.keys && this.keysFor === fingerprint) return this.keys;
    this.keys = {
      current: cur ? deriveCurrentKey(cur) : undefined,
      legacy: legacy ? deriveLegacyKey(legacy) : undefined,
    };
    this.keysFor = fingerprint;
    return this.keys;
  }

  get canEncrypt(): boolean {
    return !!this.getKeys().current;
  }

  encrypt(plain: string): string {
    const key = this.getKeys().current;
    if (!key) throw new Error('PUSH_ENCRYPTION_KEY is not configured');
    return encryptV2(plain, key);
  }

  decrypt(blob: string): string {
    return decrypt(blob, this.getKeys());
  }

  hashEndpoint(endpoint: string): string {
    return hashEndpoint(endpoint);
  }

  // --- circuit breaker --------------------------------------------------------

  /** True while the breaker is open (decryption is failing broadly). */
  get tripped(): boolean {
    if (this.trippedUntil === 0) return false;
    if (Date.now() >= this.trippedUntil) {
      this.trippedUntil = 0;
      this.failures = [];
      this.logger.warn('Push decryption circuit breaker reset; resuming.');
      return false;
    }
    return true;
  }

  /** Records one undecryptable row; trips the breaker when it is not a one-off. */
  recordDecryptFailure(reason: string): void {
    const now = Date.now();
    this.failures = this.failures.filter((t) => now - t < BREAKER_WINDOW_MS);
    this.failures.push(now);

    if (this.failures.length >= BREAKER_THRESHOLD && this.trippedUntil === 0) {
      this.trippedUntil = now + BREAKER_OPEN_MS;
      this.logger.error(
        `ALERT: ${this.failures.length} push subscriptions failed to decrypt within ` +
          `${BREAKER_WINDOW_MS / 60_000} minutes. Push sending is PAUSED for ` +
          `${BREAKER_OPEN_MS / 60_000} minutes and NO subscriptions were revoked. ` +
          'Check PUSH_ENCRYPTION_KEY / VAPID_PRIVATE_KEY on every instance (last error: ' +
          `${reason}).`,
      );
      return;
    }
    if (now - this.lastLogAt >= LOG_EVERY_MS) {
      this.lastLogAt = now;
      this.logger.error(
        `A push subscription could not be decrypted (${reason}). It was NOT revoked. ` +
          'If this repeats, the encryption key differs between deployments or was rotated ' +
          'without running `npm run push:reencrypt`.',
      );
    }
  }
}
