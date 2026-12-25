import { Inject, Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';

/**
 * Terminus ships indicators for the DB, disk and memory but not for
 * `@nestjs/cache-manager`, so this is a small custom one: a round-trip
 * set/get/del against whichever store is configured (Redis or in-memory —
 * see AppCacheModule), proving the cache is actually reachable rather than
 * just that the module loaded.
 */
@Injectable()
export class CacheHealthIndicator {
  constructor(
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    private readonly indicatorService: HealthIndicatorService,
  ) {}

  async check(key: string) {
    const indicator = this.indicatorService.check(key);
    const probeKey = `__health_probe__${Date.now()}`;

    try {
      await this.cache.set(probeKey, 'ok', 5000);
      const value = await this.cache.get(probeKey);
      await this.cache.del(probeKey);

      if (value !== 'ok') {
        return indicator.down({
          message: 'cache round-trip returned unexpected value',
        });
      }
      return indicator.up();
    } catch (error) {
      return indicator.down({
        message: error instanceof Error ? error.message : 'cache unreachable',
      });
    }
  }
}
