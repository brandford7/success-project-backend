import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { Prediction, PredictionStatus } from './entities/prediction.entity';
import { PointsSource } from './entities/points-ledger-entry.entity';
import { UserGameProfile } from './entities/user-game-profile.entity';
import { Badge, BadgeRuleType } from './entities/badge.entity';
import { UserBadge } from './entities/user-badge.entity';
import {
  LeaderboardEntry,
  LeaderboardPeriod,
} from './entities/leaderboard-entry.entity';
import { Tip, TipStatus } from '../tips/entities/tip.entity';
import { User } from '../users/entities/user.entity';
import {
  NotificationsService,
  SettledItem,
} from '../notifications/notifications.service';
import { SubmitPredictionDto } from './dto/submit-prediction.dto';
import { QueryPredictionsDto } from './dto/query-predictions.dto';
import {
  DAILY_LOGIN_POINTS,
  LOGIN_STREAK_MILESTONES,
  scorePrediction,
} from './points-rules';

@Injectable()
export class GamificationService {
  private readonly logger = new Logger(GamificationService.name);

  constructor(
    @InjectRepository(Prediction)
    private readonly predictions: Repository<Prediction>,
    @InjectRepository(UserGameProfile)
    private readonly profiles: Repository<UserGameProfile>,
    @InjectRepository(Badge) private readonly badges: Repository<Badge>,
    @InjectRepository(UserBadge)
    private readonly userBadges: Repository<UserBadge>,
    @InjectRepository(LeaderboardEntry)
    private readonly leaderboard: Repository<LeaderboardEntry>,
    @InjectRepository(Tip) private readonly tips: Repository<Tip>,
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
  ) {}

  // ===========================================================================
  // Predictions
  // ===========================================================================

  async submitPrediction(user: User, dto: SubmitPredictionDto) {
    const tip = await this.tips.findOne({
      where: { id: dto.tipId },
      select: [
        'id',
        'kickoffTime',
        'status',
        'isVip',
        'publishAt',
        'tipsterId',
      ],
      loadEagerRelations: false,
    });
    // A scheduled (not yet published) tip does not exist for users, and
    // predictions are for house tips only (never a tipster's tip).
    if (!tip || tip.tipsterId || (tip.publishAt && tip.publishAt > new Date()))
      throw new NotFoundException('Tip not found');

    // Lock: no predictions once the match has started or the tip is resulted.
    // Checked against the server clock, never a client-supplied time.
    if (tip.status !== TipStatus.PENDING || tip.kickoffTime <= new Date()) {
      throw new BadRequestException('Predictions for this tip are closed');
    }
    // Don't let non-VIP users probe/score on premium tips they can't see.
    if (tip.isVip && !user.hasActiveVip() && !user.isAdmin()) {
      throw new ForbiddenException('VIP subscription required for this tip');
    }

    try {
      const saved = await this.predictions.save(
        this.predictions.create({
          userId: user.id,
          tipId: tip.id,
          predictedOutcome: dto.predictedOutcome,
          predictedHomeScore: dto.predictedHomeScore ?? null,
          predictedAwayScore: dto.predictedAwayScore ?? null,
        }),
      );
      return saved;
    } catch (error: unknown) {
      // unique (userId, tipId): predictions are final, never editable.
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException(
          'You have already predicted this tip; predictions cannot be changed',
        );
      }
      throw error;
    }
  }

  async listMyPredictions(userId: string, q: QueryPredictionsDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const qb = this.predictions
      .createQueryBuilder('p')
      .innerJoin('p.tip', 'tip')
      .addSelect([
        'tip.id',
        'tip.match',
        'tip.league',
        'tip.pick',
        'tip.odds',
        'tip.kickoffTime',
        'tip.status',
      ])
      .where('p.userId = :userId', { userId })
      .orderBy('p.createdAt', 'DESC')
      .addOrderBy('p.id', 'DESC')
      // many-to-one join only: LIMIT/OFFSET is safe and avoids TypeORM's slower
      // two-step "distinct ids" pagination that skip/take triggers with a join.
      .limit(limit)
      .offset((page - 1) * limit);
    if (q.status) qb.andWhere('p.status = :status', { status: q.status });

    const [data, total] = await qb.getManyAndCount();
    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ===========================================================================
  // Settlement (idempotent)
  // ===========================================================================

  /**
   * Scores every unsettled prediction for a resulted tip.
   *
   * Idempotency is layered: (1) only rows with `settledAt IS NULL` are
   * selected, under a row lock, so concurrent runs serialise and the second
   * sees nothing to do; (2) the ledger's unique `(userId, source, referenceId)`
   * index turns any duplicate award into a no-op (`ON CONFLICT DO NOTHING`).
   * Ledger insert, prediction update and profile update share one transaction.
   */
  async settleTip(tipId: string): Promise<{ settled: number }> {
    const affectedUsers = new Set<string>();
    const outcomes: SettledItem[] = [];
    let settled = 0;

    await this.dataSource.transaction(async (manager) => {
      const tip = await manager.getRepository(Tip).findOne({
        where: { id: tipId },
        loadEagerRelations: false,
      });
      if (!tip || tip.status === TipStatus.PENDING) return;

      const pending = await manager.getRepository(Prediction).find({
        where: { tipId, settledAt: IsNull() },
        order: { createdAt: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });

      for (const prediction of pending) {
        const outcome = scorePrediction(prediction, tip);
        const status = outcome.isVoid
          ? PredictionStatus.VOID
          : outcome.isCorrect
            ? PredictionStatus.CORRECT
            : PredictionStatus.INCORRECT;

        await manager
          .getRepository(Prediction)
          .update(
            { id: prediction.id },
            { status, pointsAwarded: outcome.points, settledAt: new Date() },
          );
        settled++;
        affectedUsers.add(prediction.userId);
        outcomes.push({
          userId: prediction.userId,
          predictionId: prediction.id,
          tipId,
          status: outcome.isVoid
            ? 'void'
            : outcome.isCorrect
              ? 'correct'
              : 'incorrect',
          points: outcome.points,
          winStreak: 0, // filled from the committed profile below
        });

        if (outcome.isVoid) continue;

        let awarded = true;
        if (outcome.points > 0) {
          awarded = await this.appendLedger(manager, {
            userId: prediction.userId,
            source: PointsSource.PREDICTION_SETTLED,
            referenceId: prediction.id,
            points: outcome.points,
            description: `Prediction on tip ${tip.id}: base ${outcome.breakdown.base}, odds ${outcome.breakdown.oddsBonus}, scoreline ${outcome.breakdown.scorelineBonus}`,
          });
        }
        if (!awarded) continue; // already credited by an earlier run

        await this.ensureProfile(manager, prediction.userId);
        await manager.query(
          `UPDATE user_game_profiles SET
             "predictionsSettled" = "predictionsSettled" + 1,
             "predictionsCorrect" = "predictionsCorrect" + $2,
             "currentWinStreak" = CASE WHEN $2 = 1 THEN "currentWinStreak" + 1 ELSE 0 END,
             "longestWinStreak" = GREATEST("longestWinStreak",
               CASE WHEN $2 = 1 THEN "currentWinStreak" + 1 ELSE 0 END),
             "totalPoints" = "totalPoints" + $3,
             "level" = GREATEST(1, FLOOR(("totalPoints" + $3) / 500.0)::int + 1),
             "updatedAt" = now()
           WHERE "userId" = $1`,
          [prediction.userId, outcome.isCorrect ? 1 : 0, outcome.points],
        );
      }
    });

    for (const userId of affectedUsers) {
      await this.evaluateBadges(userId).catch((e: unknown) =>
        this.logger.error(`Badge evaluation failed for ${userId}`, String(e)),
      );
    }
    if (settled > 0)
      this.logger.log(`Settled ${settled} prediction(s) for tip ${tipId}`);

    // Push notifications go out strictly AFTER the settlement transaction has
    // committed, and are fire-and-forget: a push problem can never fail,
    // delay or roll back settlement.
    if (outcomes.length > 0) void this.pushSettled(outcomes);

    return { settled };
  }

  private async pushSettled(outcomes: SettledItem[]): Promise<void> {
    try {
      const profiles = await this.profiles.find({
        where: { userId: In([...new Set(outcomes.map((o) => o.userId))]) },
        select: ['userId', 'currentWinStreak'],
      });
      const streak = new Map(
        profiles.map((p) => [p.userId, p.currentWinStreak]),
      );
      await this.notifications.notifyPredictionsSettled(
        outcomes.map((o) => ({ ...o, winStreak: streak.get(o.userId) ?? 0 })),
      );
    } catch (error) {
      this.logger.error(
        'Settled-prediction push failed (settlement is unaffected)',
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /** Tips that are resulted but still have unsettled predictions (safety-net sweep). */
  async findTipsAwaitingSettlement(limit = 100): Promise<string[]> {
    const rows = await this.predictions
      .createQueryBuilder('p')
      .innerJoin(Tip, 'tip', 'tip.id = p.tipId')
      .select('DISTINCT p.tipId', 'tipId')
      .where('p.settledAt IS NULL')
      .andWhere('tip.status <> :pending', { pending: TipStatus.PENDING })
      .limit(limit)
      .getRawMany<{ tipId: string }>();
    return rows.map((r) => r.tipId);
  }

  // ===========================================================================
  // Daily login streak
  // ===========================================================================

  async checkIn(userId: string) {
    const today = new Date().toISOString().slice(0, 10);

    const result = await this.dataSource.transaction(async (manager) => {
      await this.ensureProfile(manager, userId);
      const profile = await manager
        .getRepository(UserGameProfile)
        .findOneOrFail({
          where: { userId },
          lock: { mode: 'pessimistic_write' },
        });

      if (profile.lastLoginDate === today) {
        return { profile, awarded: 0, alreadyCheckedIn: true };
      }

      const yesterday = new Date(Date.now() - 86_400_000)
        .toISOString()
        .slice(0, 10);
      const streak =
        profile.lastLoginDate === yesterday
          ? profile.currentLoginStreak + 1
          : 1;

      let points = 0;
      if (
        await this.appendLedger(manager, {
          userId,
          source: PointsSource.DAILY_LOGIN,
          referenceId: today,
          points: DAILY_LOGIN_POINTS,
          description: 'Daily check-in',
        })
      ) {
        points += DAILY_LOGIN_POINTS;
      }

      const milestone = LOGIN_STREAK_MILESTONES.find((m) => m.days === streak);
      if (
        milestone &&
        (await this.appendLedger(manager, {
          userId,
          source: PointsSource.STREAK_BONUS,
          referenceId: `login-streak-${milestone.days}`,
          points: milestone.bonus,
          description: `${milestone.days}-day login streak`,
        }))
      ) {
        points += milestone.bonus;
      }

      profile.currentLoginStreak = streak;
      profile.longestLoginStreak = Math.max(profile.longestLoginStreak, streak);
      profile.lastLoginDate = today;
      profile.totalPoints += points;
      profile.level = UserGameProfile.levelForPoints(profile.totalPoints);
      await manager.getRepository(UserGameProfile).save(profile);

      return { profile, awarded: points, alreadyCheckedIn: false };
    });

    if (!result.alreadyCheckedIn) await this.evaluateBadges(userId);

    return {
      alreadyCheckedIn: result.alreadyCheckedIn,
      pointsAwarded: result.awarded,
      currentLoginStreak: result.profile.currentLoginStreak,
      longestLoginStreak: result.profile.longestLoginStreak,
    };
  }

  async getStreaks(userId: string) {
    const p = await this.getOrDefaultProfile(userId);
    const today = new Date().toISOString().slice(0, 10);
    return {
      currentLoginStreak: p.currentLoginStreak,
      longestLoginStreak: p.longestLoginStreak,
      checkedInToday: p.lastLoginDate === today,
      currentWinStreak: p.currentWinStreak,
      longestWinStreak: p.longestWinStreak,
      nextMilestone:
        LOGIN_STREAK_MILESTONES.find((m) => m.days > p.currentLoginStreak) ??
        null,
    };
  }

  // ===========================================================================
  // Profile / badges
  // ===========================================================================

  async getMyStats(userId: string) {
    const p = await this.getOrDefaultProfile(userId);
    const rank = await this.leaderboard.findOne({
      where: {
        period: LeaderboardPeriod.ALL_TIME,
        periodKey: 'all',
        userId,
      },
    });
    return {
      totalPoints: p.totalPoints,
      level: p.level,
      pointsForNextLevel: UserGameProfile.pointsForNextLevel(p.level),
      predictionsSettled: p.predictionsSettled,
      predictionsCorrect: p.predictionsCorrect,
      accuracy:
        p.predictionsSettled > 0
          ? Number(
              ((p.predictionsCorrect / p.predictionsSettled) * 100).toFixed(1),
            )
          : 0,
      currentWinStreak: p.currentWinStreak,
      longestWinStreak: p.longestWinStreak,
      currentLoginStreak: p.currentLoginStreak,
      longestLoginStreak: p.longestLoginStreak,
      // Competition rank (ties share it), same number the leaderboard shows.
      allTimeRank: rank ? (rank.competitionRank ?? rank.rank) : null,
    };
  }

  async getMyBadges(userId: string) {
    const rows = await this.userBadges.find({
      where: { userId },
      order: { unlockedAt: 'DESC' },
    });
    return rows.map((r) => ({ ...r.badge, unlockedAt: r.unlockedAt }));
  }

  async getCatalogue(): Promise<Badge[]> {
    return this.badges.find({
      where: { isActive: true },
      order: { code: 'ASC' },
    });
  }

  /** Unlocks any active badge whose rule the user now satisfies. Idempotent. */
  async evaluateBadges(userId: string): Promise<string[]> {
    const profile = await this.profiles.findOne({ where: { userId } });
    if (!profile) return [];

    const unlockedIds = new Set(
      (
        await this.userBadges.find({
          where: { userId },
          select: ['badgeId'],
          loadEagerRelations: false,
        })
      ).map((b) => b.badgeId),
    );
    const candidates = (
      await this.badges.find({ where: { isActive: true } })
    ).filter((b) => !unlockedIds.has(b.id));

    const metric = (type: BadgeRuleType): number => {
      switch (type) {
        case BadgeRuleType.TOTAL_POINTS:
          return profile.totalPoints;
        case BadgeRuleType.WIN_STREAK:
          return profile.longestWinStreak;
        case BadgeRuleType.PREDICTIONS_CORRECT:
          return profile.predictionsCorrect;
        case BadgeRuleType.LOGIN_STREAK:
          return profile.longestLoginStreak;
      }
    };

    const newly: string[] = [];
    for (const badge of candidates) {
      if (metric(badge.unlockRule.type) >= badge.unlockRule.threshold) {
        const res = await this.userBadges
          .createQueryBuilder()
          .insert()
          .values({ userId, badgeId: badge.id })
          .orIgnore()
          .execute();
        if (res.identifiers.length > 0 && res.identifiers[0])
          newly.push(badge.code);
      }
    }
    return newly;
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /** Returns true when a new ledger row was written, false if it already existed. */
  private async appendLedger(
    manager: EntityManager,
    entry: {
      userId: string;
      source: PointsSource;
      referenceId: string;
      points: number;
      description: string;
    },
  ): Promise<boolean> {
    const rows: unknown[] = await manager.query(
      `INSERT INTO points_ledger_entries ("userId", source, "referenceId", points, description)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT ("userId", source, "referenceId") DO NOTHING
       RETURNING id`,
      [
        entry.userId,
        entry.source,
        entry.referenceId,
        entry.points,
        entry.description,
      ],
    );
    return rows.length > 0;
  }

  private async ensureProfile(manager: EntityManager, userId: string) {
    await manager.query(
      `INSERT INTO user_game_profiles ("userId") VALUES ($1) ON CONFLICT ("userId") DO NOTHING`,
      [userId],
    );
  }

  private async getOrDefaultProfile(userId: string): Promise<UserGameProfile> {
    return (
      (await this.profiles.findOne({ where: { userId } })) ??
      this.profiles.create({
        userId,
        totalPoints: 0,
        level: 1,
        predictionsSettled: 0,
        predictionsCorrect: 0,
        currentWinStreak: 0,
        longestWinStreak: 0,
        currentLoginStreak: 0,
        longestLoginStreak: 0,
        lastLoginDate: null,
      })
    );
  }
}
