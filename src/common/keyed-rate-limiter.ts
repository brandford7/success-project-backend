import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { createHash } from 'crypto';

/** 429 carrying an exact `Retry-After` (seconds); the global filter sets the header. */
export class RateLimitedException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super('Too many requests, please slow down', HttpStatus.TOO_MANY_REQUESTS);
  }
}

export interface KeyedLimitResult {
  blocked: boolean;
  /** Seconds until the caller may try again (only meaningful when blocked). */
  retryAfterSeconds: number;
}

/**
 * Fixed-window counters keyed on something other than the client IP (a hash
 * of a presented token, a target e-mail address, a user id).
 *
 * Built on the SAME storage the global ThrottlerGuard uses, so swapping in a
 * shared (Redis) throttler storage for multi-instance deployments covers
 * these limits too. Keys are hashed, so raw tokens / addresses never sit in
 * the counter store.
 */
@Injectable()
export class KeyedRateLimiter {
  constructor(
    @Inject(ThrottlerStorage) private readonly storage: ThrottlerStorage,
  ) {}

  static digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  /** Counts one (or `weight`) hit against `scope:key`; reports whether it is over `limit` per `ttlMs`. */
  async hit(
    scope: string,
    key: string,
    limit: number,
    ttlMs: number,
    weight = 1,
  ): Promise<KeyedLimitResult> {
    const storageKey = KeyedRateLimiter.digest(`${scope}:${key}`);
    let record = await this.storage.increment(
      storageKey,
      ttlMs,
      limit,
      ttlMs,
      scope,
    );
    for (let i = 1; i < weight; i++) {
      record = await this.storage.increment(
        storageKey,
        ttlMs,
        limit,
        ttlMs,
        scope,
      );
    }
    return {
      blocked: record.isBlocked,
      retryAfterSeconds: Math.max(
        1,
        record.timeToBlockExpire || record.timeToExpire,
      ),
    };
  }

  /** Adds `extraHits` to a key that ThrottlerGuard already counts (heavier penalty for failures). */
  async penalize(
    storageKey: string,
    limit: number,
    ttlMs: number,
    throttlerName: string,
    extraHits: number,
  ): Promise<void> {
    for (let i = 0; i < extraHits; i++) {
      await this.storage.increment(
        storageKey,
        ttlMs,
        limit,
        ttlMs,
        throttlerName,
      );
    }
  }
}
