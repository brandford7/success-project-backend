import { Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { Request } from 'express';
import { AppConfigService } from '../../config/app-config.service';
import { rateLimitIp } from '../client-ip';

/**
 * The global ThrottlerGuard, keyed on the visitor IP. Identical to the stock
 * guard except for the tracker: SSR requests from our own Nuxt server that
 * carry a valid SSR_PROXY_SECRET are keyed on the visitor IP they forward
 * (see common/client-ip.ts); everything else on `req.ip`.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    private readonly config: AppConfigService,
  ) {
    super(options, storage, reflector);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- async by base-class contract
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    return rateLimitIp(req as unknown as Request, this.config.ssrProxySecret);
  }
}
