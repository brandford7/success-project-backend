import { Controller, Get } from '@nestjs/common';
import { getHeapStatistics } from 'v8';
import {
  HealthCheck,
  HealthCheckService,
  TypeOrmHealthIndicator,
  MemoryHealthIndicator,
  DiskHealthIndicator,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { HealthCheckResponseDto } from '../common/dto/response-schemas.dto';
import { Public } from '../common/decorators/public.decorator';
import { CacheHealthIndicator } from './cache-health.indicator';

/**
 * Memory thresholds are relative to V8's real heap ceiling, not a fixed
 * 300 MB / 500 MB. V8 grows the heap lazily and collects late, so a perfectly
 * healthy process serving traffic routinely sits above a few hundred MB; the
 * old fixed limits made /health/live return 503 under ordinary load (observed
 * in the scale test), which would have had an orchestrator restart healthy
 * pods exactly when they were busiest. "Within 10% of the heap limit" is the
 * condition that actually predicts an out-of-memory crash.
 */
const HEAP_FAIL_RATIO = 0.9;
const heapLimitBytes = () => getHeapStatistics().heap_size_limit;

/**
 * Split into liveness and readiness, which mean different things to an
 * orchestrator:
 *
 * - **Liveness** ("is the process alive, restart it if not") must never
 *   depend on the database — a slow/unreachable DB would make Kubernetes
 *   kill and restart healthy pods in a loop, taking down the one thing that
 *   might have recovered the DB connection.
 * - **Readiness** ("should traffic be routed here right now") does check the
 *   database, cache and resource headroom, since those are exactly the
 *   conditions under which a pod should be pulled from the load balancer
 *   without being restarted.
 *
 * `/health` is kept as a plain alias of readiness for anything (older
 * monitors, the existing frontend) that only knows one health endpoint.
 */
@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly db: TypeOrmHealthIndicator,
    private readonly memory: MemoryHealthIndicator,
    private readonly disk: DiskHealthIndicator,
    private readonly cacheIndicator: CacheHealthIndicator,
  ) {}

  @Get()
  @Public()
  @HealthCheck()
  @ApiOkResponse({ type: HealthCheckResponseDto })
  check() {
    return this.readiness();
  }

  @Get('live')
  @Public()
  @HealthCheck()
  @ApiOkResponse({ type: HealthCheckResponseDto })
  liveness() {
    return this.health.check([
      // Process-local only: catches an event-loop-blocking leak without
      // depending on any external system.
      () =>
        this.memory.checkHeap(
          'memory_heap',
          HEAP_FAIL_RATIO * heapLimitBytes(),
        ),
    ]);
  }

  @Get('ready')
  @Public()
  @HealthCheck()
  @ApiOkResponse({ type: HealthCheckResponseDto })
  readiness() {
    return this.health.check([
      () => this.db.pingCheck('database', { timeout: 3000 }),
      () => this.cacheIndicator.check('cache'),
      () =>
        this.memory.checkHeap(
          'memory_heap',
          HEAP_FAIL_RATIO * heapLimitBytes(),
        ),
      () => this.memory.checkRSS('memory_rss', 1.25 * heapLimitBytes()),
      () =>
        this.disk.checkStorage('disk', {
          path: process.platform === 'win32' ? 'C:\\' : '/',
          thresholdPercent: 0.9,
        }),
    ]);
  }
}
