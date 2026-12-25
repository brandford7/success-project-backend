import { Module } from '@nestjs/common';
import { CacheModule } from '@nestjs/cache-manager';
import { createKeyv } from '@keyv/redis';
import { Keyv } from 'keyv';
import { CacheableMemory } from 'cacheable';
import { AppConfigService } from '../config/app-config.service';

/**
 * Hot-read-path cache (public tips feed, leaderboards, plan catalogue).
 *
 * Uses Redis when `REDIS_URL` is configured — required for correctness once
 * there is more than one API instance, since an in-memory cache would let
 * different instances serve stale, mutually-inconsistent data after a write
 * invalidates it on only one of them. Falls back to an in-process LRU store
 * otherwise, so local development and single-instance deployments don't need
 * a Redis server just to boot.
 */
@Module({
  imports: [
    CacheModule.registerAsync({
      isGlobal: true,
      useFactory: (config: AppConfigService) => {
        const ttlMs = config.cacheTtlSeconds * 1000;

        if (config.redisUrl) {
          return {
            ttl: ttlMs,
            stores: [createKeyv(config.redisUrl)],
          };
        }

        return {
          ttl: ttlMs,
          stores: [
            new Keyv({
              store: new CacheableMemory({ ttl: ttlMs, lruSize: 2000 }),
            }),
          ],
        };
      },
      inject: [AppConfigService],
    }),
  ],
  exports: [CacheModule],
})
export class AppCacheModule {}
