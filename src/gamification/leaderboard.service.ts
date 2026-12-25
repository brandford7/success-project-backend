import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { DataSource, Repository } from 'typeorm';
import {
  LeaderboardEntry,
  LeaderboardPeriod,
} from './entities/leaderboard-entry.entity';
import { GamificationService } from './gamification.service';

const ADVISORY_LOCK_KEY = 72173322;
const ENUM = 'leaderboard_entries_period_enum';

/** Masks an identifier so the public board never exposes full emails/phones. */
export function maskIdentifier(email: string | null, phone: string | null) {
  if (email) {
    const [local] = email.split('@');
    return `${local.slice(0, 2)}***`;
  }
  if (phone) return `***${phone.slice(-3)}`;
  return 'Player';
}

@Injectable()
export class LeaderboardService {
  private readonly logger = new Logger(LeaderboardService.name);

  constructor(
    @InjectRepository(LeaderboardEntry)
    private readonly entries: Repository<LeaderboardEntry>,
    private readonly dataSource: DataSource,
    private readonly gamification: GamificationService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  // ---------------------------------------------------------------------------
  // Read path — index-ordered range scans over the materialised table
  // ---------------------------------------------------------------------------

  periodKeyFor(period: LeaderboardPeriod, now = new Date()): string {
    if (period === LeaderboardPeriod.ALL_TIME) return 'all';
    if (period === LeaderboardPeriod.MONTHLY) {
      return now.toISOString().slice(0, 7);
    }
    // ISO week
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const week = Math.ceil(
      ((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
    );
    return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
  }

  async getPage(period: LeaderboardPeriod, page: number, limit: number) {
    const key = `lb:${period}:${page}:${limit}`;
    const cached = await this.cache.get<unknown>(key);
    if (cached) return cached as ReturnType<LeaderboardService['loadPage']>;
    // Coalesce concurrent misses for the same page into ONE database load
    // (a burst of requests for an uncached page otherwise runs N identical
    // queries - see "Performance at scale" in BACKEND_CHANGES.md).
    const inflight = this.inflight.get(key);
    if (inflight) return inflight;
    const load = this.loadPage(period, page, limit)
      .then(async (result) => {
        await this.cache.set(key, result, 30_000);
        return result;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, load);
    return load;
  }

  private readonly inflight = new Map<
    string,
    ReturnType<LeaderboardService['loadPage']>
  >();

  /** Board size, cached: an index-only COUNT over the whole board per page view was the slowest part of a deep-page read. */
  private async boardSize(period: LeaderboardPeriod, periodKey: string) {
    const key = `lb:count:${period}:${periodKey}`;
    const cached = await this.cache.get<number>(key);
    if (typeof cached === 'number') return cached;
    const total = await this.entries.count({ where: { period, periodKey } });
    await this.cache.set(key, total, 30_000);
    return total;
  }

  private async loadPage(
    period: LeaderboardPeriod,
    page: number,
    limit: number,
  ) {
    const periodKey = this.periodKeyFor(period);
    // `rank` is the unique 1..N display position (deterministic tiebreak), so a
    // position range replaces OFFSET and pagination stays stable. The rank
    // SHOWN is the competition rank (ties share it: 1, 2, =3, =3, 5); `tied`
    // is derived from the neighbouring positions via the same index.
    const rowsQuery = this.dataSource.query<
      Array<{
        position: number;
        rank: number;
        points: number;
        userId: string;
        email: string | null;
        phone: string | null;
        tied: boolean;
      }>
    >(
      `SELECT e.rank AS position,
              COALESCE(e."competitionRank", e.rank) AS rank,
              e.points, e."userId", u.email, u."phoneNumber" AS phone,
              EXISTS (SELECT 1 FROM leaderboard_entries x
                       WHERE x.period = e.period AND x."periodKey" = e."periodKey"
                         AND x.rank IN (e.rank - 1, e.rank + 1)
                         AND x.points = e.points) AS tied
         FROM leaderboard_entries e
         JOIN users u ON u.id = e."userId"
        WHERE e.period = $1 AND e."periodKey" = $2
          AND e.rank > $3 AND e.rank <= $4
        ORDER BY e.rank ASC`,
      [period, periodKey, (page - 1) * limit, page * limit],
    );
    const [rows, total] = await Promise.all([
      rowsQuery,
      this.boardSize(period, periodKey),
    ]);
    return {
      period,
      periodKey,
      data: rows.map((r) => ({
        rank: Number(r.rank),
        position: Number(r.position),
        tied: Boolean(r.tied),
        points: Number(r.points),
        userId: r.userId,
        displayName: maskIdentifier(r.email, r.phone),
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getMyRank(userId: string, period: LeaderboardPeriod) {
    const [row] = await this.dataSource.query<
      Array<{ rank: number; position: number; points: number; tied: boolean }>
    >(
      `SELECT COALESCE(e."competitionRank", e.rank) AS rank, e.rank AS position,
              e.points,
              EXISTS (SELECT 1 FROM leaderboard_entries x
                       WHERE x.period = e.period AND x."periodKey" = e."periodKey"
                         AND x.rank IN (e.rank - 1, e.rank + 1)
                         AND x.points = e.points) AS tied
         FROM leaderboard_entries e
        WHERE e.period = $1 AND e."periodKey" = $2 AND e."userId" = $3`,
      [period, this.periodKeyFor(period), userId],
    );
    return row
      ? {
          rank: Number(row.rank),
          position: Number(row.position),
          points: Number(row.points),
          tied: Boolean(row.tied),
        }
      : null;
  }

  // ---------------------------------------------------------------------------
  // Rebuild job (multi-instance safe via advisory lock)
  // ---------------------------------------------------------------------------

  @Cron(CronExpression.EVERY_5_MINUTES)
  async scheduledRebuild(): Promise<void> {
    await this.withLock(async () => {
      await this.rebuildAll();
      // Safety net for tips resulted via a path that missed the direct hook.
      for (const tipId of await this.gamification.findTipsAwaitingSettlement()) {
        await this.gamification.settleTip(tipId);
      }
    });
  }

  async rebuildAll(): Promise<void> {
    const started = new Date();
    await this.dataSource.transaction(async (m) => {
      const upsert = `
        ON CONFLICT (period, "periodKey", "userId") DO UPDATE
        SET rank = EXCLUDED.rank, "competitionRank" = EXCLUDED."competitionRank",
            points = EXCLUDED.points, "computedAt" = EXCLUDED."computedAt"`;

      await m.query(
        `INSERT INTO leaderboard_entries (period, "periodKey", "userId", rank, "competitionRank", points, "computedAt")
         SELECT 'all_time'::${ENUM}, 'all', "userId",
                ROW_NUMBER() OVER (ORDER BY "totalPoints" DESC, "updatedAt" ASC, "userId")::int,
                RANK() OVER (ORDER BY "totalPoints" DESC)::int,
                "totalPoints", $1
         FROM user_game_profiles WHERE "totalPoints" > 0 ${upsert}`,
        [started],
      );

      const windowed = (period: string, trunc: string, keyFmt: string) =>
        m.query(
          `INSERT INTO leaderboard_entries (period, "periodKey", "userId", rank, "competitionRank", points, "computedAt")
           SELECT '${period}'::${ENUM}, to_char(timezone('utc', now()), '${keyFmt}'), "userId",
                  ROW_NUMBER() OVER (ORDER BY SUM(points) DESC, MIN("createdAt") ASC, "userId")::int,
                  RANK() OVER (ORDER BY SUM(points) DESC)::int,
                  SUM(points)::int, $1
           FROM points_ledger_entries
           WHERE "createdAt" >= date_trunc('${trunc}', timezone('utc', now())) AT TIME ZONE 'utc'
           GROUP BY "userId" HAVING SUM(points) > 0 ${upsert}`,
          [started],
        );
      await windowed('monthly', 'month', 'YYYY-MM');
      await windowed('weekly', 'week', 'IYYY-"W"IW');

      // Drop rows for users who fell off the board during this run.
      await m.query(
        `DELETE FROM leaderboard_entries WHERE "computedAt" < $1
         AND ((period = 'all_time') OR ("periodKey" = to_char(timezone('utc', now()), 'YYYY-MM') AND period = 'monthly')
              OR ("periodKey" = to_char(timezone('utc', now()), 'IYYY-"W"IW') AND period = 'weekly'))`,
        [started],
      );
    });
  }

  private async withLock(work: () => Promise<void>): Promise<void> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const res = (await runner.query(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [ADVISORY_LOCK_KEY],
      )) as Array<{ locked: boolean }>;
      if (!res[0]?.locked) return;
      try {
        await work();
      } catch (e) {
        this.logger.error(
          'Leaderboard rebuild failed',
          e instanceof Error ? e.stack : String(e),
        );
      } finally {
        await runner
          .query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY])
          .catch(() => undefined);
      }
    } finally {
      await runner.release();
    }
  }
}
