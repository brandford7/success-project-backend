import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Tip, TipStatus } from '../tips/entities/tip.entity';
import { TipsService } from '../tips/tips.service';
import { User } from '../users/entities/user.entity';
import {
  TipsterProfile,
  TipsterStatus,
} from './entities/tipster-profile.entity';
import {
  DAILY_TIP_CAP,
  RANKED_MIN_SETTLED,
  TIPSTERS_CACHE_TTL_MS,
  TIPSTERS_VERSION_KEY,
  type TipsterSort,
} from './tipsters.constants';
import {
  bannedMessage,
  bannedPhrase,
  bioProblem,
  checkTipsterTip,
  cleanLeagues,
  displayNameProblem,
  handleProblem,
  isLocked,
  leaguesProblem,
  lockTime,
  utcDayStart,
  type TipsterTipInput,
} from './tipster-rules';
import {
  computeStats,
  finishStats,
  type TipsterAggregate,
  type TipsterStats,
} from './tipster-stats';
import type {
  AdminTipstersQueryDto,
  ApplyTipsterDto,
  UpdateTipsterDto,
} from './tipsters.dto';

/** A tip as shown on tipster pages: no creator, no internal ids. */
export interface TipsterTipView {
  id: string;
  match: string;
  league: string;
  category: string;
  pick: string;
  odds: number;
  reasoning: string | null;
  kickoffTime: Date;
  status: TipStatus;
  homeScore: number | null;
  awayScore: number | null;
  resultNotes: string | null;
  isVip: false;
}

/** The tipster's own view of a tip: when it locks. */
export interface OwnTipView extends TipsterTipView {
  locksAt: Date;
  locked: boolean;
}

export interface PublicTipster {
  handle: string;
  displayName: string;
  bio: string;
  leagues: string[];
  memberSince: Date | null;
}

export interface TipsterListItem extends Omit<PublicTipster, 'bio'> {
  rank: number | null;
  stats: TipsterStats;
}

export interface Paginated<T> {
  data: T[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

const TIP_FIELDS = [
  'id',
  'match',
  'league',
  'category',
  'pick',
  'odds',
  'reasoning',
  'kickoffTime',
  'status',
  'homeScore',
  'awayScore',
  'resultNotes',
] as const;

const SETTLED = [TipStatus.WON, TipStatus.LOST, TipStatus.VOID];

function pageMeta(total: number, page: number, limit: number) {
  return { total, page, limit, totalPages: Math.ceil(total / limit) };
}

function toTipView(t: Pick<Tip, (typeof TIP_FIELDS)[number]>): TipsterTipView {
  return {
    id: t.id,
    match: t.match,
    league: t.league,
    category: t.category,
    pick: t.pick,
    odds: Number(t.odds),
    reasoning: t.reasoning ?? null,
    kickoffTime: t.kickoffTime,
    status: t.status,
    homeScore: t.homeScore ?? null,
    awayScore: t.awayScore ?? null,
    resultNotes: t.resultNotes ?? null,
    isVip: false,
  };
}

function toOwnTipView(
  t: Pick<Tip, (typeof TIP_FIELDS)[number]>,
  now = new Date(),
): OwnTipView {
  return {
    ...toTipView(t),
    locksAt: lockTime(t.kickoffTime),
    locked: t.status !== TipStatus.PENDING || isLocked(t.kickoffTime, now),
  };
}

function toPublic(p: TipsterProfile): PublicTipster {
  return {
    handle: p.handle,
    displayName: p.displayName,
    bio: p.bio ?? '',
    leagues: p.leagues ?? [],
    memberSince: p.approvedAt ?? null,
  };
}

/** The applicant's own view: status and the admin's reasons, never the reviewer. */
function toOwnProfile(p: TipsterProfile) {
  return {
    id: p.id,
    handle: p.handle,
    displayName: p.displayName,
    bio: p.bio ?? '',
    leagues: p.leagues ?? [],
    status: p.status,
    appliedAt: p.appliedAt,
    reviewedAt: p.reviewedAt,
    approvedAt: p.approvedAt,
    rejectionReason: p.rejectionReason,
    suspendedReason: p.suspendedReason,
  };
}

function isUniqueViolation(e: unknown, constraint?: string): boolean {
  const err = e as {
    code?: string;
    constraint?: string;
    driverError?: { constraint?: string };
  };
  if (err?.code !== '23505') return false;
  if (!constraint) return true;
  return (err.constraint ?? err.driverError?.constraint) === constraint;
}

@Injectable()
export class TipstersService {
  constructor(
    @InjectRepository(TipsterProfile)
    private readonly profiles: Repository<TipsterProfile>,
    @InjectRepository(Tip) private readonly tips: Repository<Tip>,
    private readonly dataSource: DataSource,
    private readonly tipsService: TipsService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  // ===========================================================================
  // cache: keys embed the tip version (bumped by every tip write, including
  // admin settlement) and the tipster version (profile and tipster-tip writes)
  // ===========================================================================

  private async cacheKey(...parts: unknown[]): Promise<string> {
    const [tv, sv] = await Promise.all([
      this.tipsService.cacheVersion(),
      this.cache.get<number>(TIPSTERS_VERSION_KEY),
    ]);
    return `tipsters:${tv}:${sv ?? 0}:${JSON.stringify(parts)}`;
  }

  private async invalidate(): Promise<void> {
    const v = (await this.cache.get<number>(TIPSTERS_VERSION_KEY)) ?? 0;
    await this.cache.set(TIPSTERS_VERSION_KEY, v + 1, 0);
  }

  // ===========================================================================
  // applying and the tipster's own profile
  // ===========================================================================

  private async findByUser(userId: string): Promise<TipsterProfile | null> {
    return this.profiles.findOne({ where: { userId } });
  }

  /** The profile of a tipster who may post right now (status checked on every call). */
  private async requireActive(user: User): Promise<TipsterProfile> {
    const p = await this.findByUser(user.id);
    if (!p) throw new ForbiddenException('Apply to become a tipster first');
    if (p.status === TipsterStatus.PENDING)
      throw new ForbiddenException('Your application is waiting for review');
    if (p.status === TipsterStatus.REJECTED)
      throw new ForbiddenException('Your application was not approved');
    if (p.status === TipsterStatus.SUSPENDED)
      throw new ForbiddenException('Your tipster account is suspended');
    return p;
  }

  private checkProfileText(fields: {
    handle?: string;
    displayName?: string;
    bio?: string;
    leagues?: string[];
  }): void {
    if (fields.handle !== undefined) {
      const hp = handleProblem(fields.handle);
      if (hp) throw new BadRequestException(hp);
    }
    if (fields.displayName !== undefined) {
      const dp = displayNameProblem(fields.displayName);
      if (dp) throw new BadRequestException(dp);
    }
    const bp = bioProblem(fields.bio);
    if (bp) throw new BadRequestException(bp);
    if (fields.leagues) {
      const lp = leaguesProblem(fields.leagues);
      if (lp) throw new BadRequestException(lp);
    }
    const banned = bannedPhrase(
      fields.handle,
      fields.displayName,
      fields.bio,
      ...(fields.leagues ?? []),
    );
    if (banned) throw new BadRequestException(bannedMessage(banned));
  }

  async apply(user: User, dto: ApplyTipsterDto) {
    if (!user.email || !user.isEmailVerified()) {
      throw new ForbiddenException(
        'Verify your email address before you apply: we use it to contact tipsters',
      );
    }
    const leagues = cleanLeagues(dto.leagues);
    const fields = {
      handle: dto.handle,
      displayName: dto.displayName.trim(),
      bio: (dto.bio ?? '').trim(),
      leagues,
    };
    this.checkProfileText(fields);

    const existing = await this.findByUser(user.id);
    if (existing && existing.status !== TipsterStatus.REJECTED) {
      throw new ConflictException(
        existing.status === TipsterStatus.PENDING
          ? 'You have already applied: your application is waiting for review'
          : existing.status === TipsterStatus.ACTIVE
            ? 'You are already a tipster'
            : 'Your tipster account is suspended',
      );
    }
    try {
      const saved = existing
        ? // a rejected applicant may apply again with changes
          await this.profiles.save(
            Object.assign(existing, fields, {
              status: TipsterStatus.PENDING,
              appliedAt: new Date(),
              rejectionReason: null,
            }),
          )
        : await this.profiles.save(
            this.profiles.create({
              userId: user.id,
              ...fields,
              status: TipsterStatus.PENDING,
              appliedAt: new Date(),
            }),
          );
      await this.invalidate();
      return { profile: toOwnProfile(saved) };
    } catch (e) {
      if (isUniqueViolation(e, 'UQ_tipster_profiles_handle'))
        throw new ConflictException('That handle is taken. Choose another one');
      if (isUniqueViolation(e))
        throw new ConflictException('You have already applied');
      throw e;
    }
  }

  async getMine(user: User) {
    const p = await this.findByUser(user.id);
    if (!p) {
      return {
        profile: null,
        emailVerified: !!user.email && user.isEmailVerified(),
        dailyCap: DAILY_TIP_CAP,
      };
    }
    const showStats = !!p.approvedAt;
    const [stats, postedToday] = await Promise.all([
      showStats ? this.statsFor(p.id) : Promise.resolve(null),
      this.postedToday(this.dataSource.manager, p.id),
    ]);
    return {
      profile: toOwnProfile(p),
      emailVerified: !!user.email && user.isEmailVerified(),
      stats,
      postedToday,
      dailyCap: DAILY_TIP_CAP,
    };
  }

  async updateMine(user: User, dto: UpdateTipsterDto) {
    const p = await this.findByUser(user.id);
    if (!p) throw new NotFoundException('You have not applied to be a tipster');
    if (p.status === TipsterStatus.SUSPENDED)
      throw new ForbiddenException('Your tipster account is suspended');
    if (
      dto.handle !== undefined &&
      dto.handle !== p.handle &&
      (p.status === TipsterStatus.ACTIVE || p.approvedAt)
    ) {
      throw new BadRequestException('Your handle cannot change after approval');
    }
    const fields: Partial<TipsterProfile> = {};
    if (dto.handle !== undefined) fields.handle = dto.handle;
    if (dto.displayName !== undefined)
      fields.displayName = dto.displayName.trim();
    if (dto.bio !== undefined) fields.bio = dto.bio.trim();
    if (dto.leagues !== undefined) fields.leagues = cleanLeagues(dto.leagues);
    this.checkProfileText({
      handle: fields.handle,
      displayName: fields.displayName,
      bio: fields.bio,
      leagues: fields.leagues,
    });
    try {
      const saved = await this.profiles.save(Object.assign(p, fields));
      await this.invalidate();
      return { profile: toOwnProfile(saved) };
    } catch (e) {
      if (isUniqueViolation(e, 'UQ_tipster_profiles_handle'))
        throw new ConflictException('That handle is taken. Choose another one');
      throw e;
    }
  }

  // ===========================================================================
  // the tipster's tips (free only; tipsters never settle)
  // ===========================================================================

  private async postedToday(
    m: EntityManager,
    tipsterId: string,
  ): Promise<number> {
    const [row] = await m.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM tips WHERE "tipsterId" = $1 AND "createdAt" >= $2`,
      [tipsterId, utcDayStart()],
    );
    return Number(row?.n ?? 0);
  }

  private async assertNoDuplicate(
    m: EntityManager,
    tipsterId: string,
    tip: { match: string; pick: string; kickoffTime: Date },
    exceptId?: string,
  ): Promise<void> {
    const rows = await m.query<unknown[]>(
      `SELECT 1 FROM tips
        WHERE "tipsterId" = $1 AND lower(match) = lower($2) AND pick = $3
          AND ("kickoffTime" AT TIME ZONE 'UTC')::date = ($4::timestamptz AT TIME ZONE 'UTC')::date
          AND ($5::uuid IS NULL OR id <> $5::uuid)
        LIMIT 1`,
      [tipsterId, tip.match, tip.pick, tip.kickoffTime, exceptId ?? null],
    );
    if (rows.length)
      throw new ConflictException(
        'You already posted this pick for this match',
      );
  }

  private clean(dto: TipsterTipInput) {
    const r = checkTipsterTip(dto);
    if ('problem' in r) throw new BadRequestException(r.problem);
    return r.tip;
  }

  async postTip(user: User, dto: TipsterTipInput): Promise<OwnTipView> {
    const profile = await this.requireActive(user);
    const tip = this.clean(dto);
    try {
      const saved = await this.dataSource.transaction(async (m) => {
        // serialise one tipster's posts so the daily cap holds under concurrency
        await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `tipster:${profile.id}`,
        ]);
        if ((await this.postedToday(m, profile.id)) >= DAILY_TIP_CAP) {
          throw new BadRequestException(
            `Daily limit reached: ${DAILY_TIP_CAP} tips per day. It resets at 00:00 GMT`,
          );
        }
        await this.assertNoDuplicate(m, profile.id, tip);
        const repo = m.getRepository(Tip);
        return repo.save(
          repo.create({
            ...tip,
            status: TipStatus.PENDING,
            isVip: false, // stage 1: tipster tips are always free
            publishAt: null,
            tipsterId: profile.id,
            createdBy: { id: user.id } as User,
          }),
        );
      });
      await this.invalidate();
      return toOwnTipView(saved);
    } catch (e) {
      if (isUniqueViolation(e, 'UQ_tips_tipster_dup'))
        throw new ConflictException(
          'You already posted this pick for this match',
        );
      throw e;
    }
  }

  async listMyTips(user: User, page = 1, limit = 20) {
    const p = await this.findByUser(user.id);
    if (!p) throw new NotFoundException('You have not applied to be a tipster');
    const [upcoming, [settled, total]] = await Promise.all([
      this.tips.find({
        select: [...TIP_FIELDS],
        where: { tipsterId: p.id, status: TipStatus.PENDING },
        order: { kickoffTime: 'ASC', id: 'ASC' },
        take: 200,
      }),
      this.tips
        .createQueryBuilder('tip')
        .select(TIP_FIELDS.map((f) => `tip.${f}`))
        .where('tip.tipsterId = :id', { id: p.id })
        .andWhere('tip.status IN (:...settled)', { settled: SETTLED })
        .orderBy('tip.kickoffTime', 'DESC')
        .addOrderBy('tip.id', 'DESC')
        .skip((page - 1) * limit)
        .take(limit)
        .getManyAndCount(),
    ]);
    const now = new Date();
    return {
      upcoming: upcoming.map((t) => toOwnTipView(t, now)),
      settled: {
        data: settled.map((t) => toOwnTipView(t, now)),
        meta: pageMeta(total, page, limit),
      },
    };
  }

  /** The tip locked for update, if it belongs to this tipster and can still change. */
  private async lockOwnTip(
    m: EntityManager,
    tipsterId: string,
    id: string,
  ): Promise<Tip> {
    const tip = await m.getRepository(Tip).findOne({
      where: { id, tipsterId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!tip) throw new NotFoundException('Tip not found');
    if (tip.status !== TipStatus.PENDING || isLocked(tip.kickoffTime)) {
      throw new ConflictException(
        'This tip is locked: tips cannot change from 5 minutes before kickoff',
      );
    }
    return tip;
  }

  async updateTip(
    user: User,
    id: string,
    dto: TipsterTipInput,
  ): Promise<OwnTipView> {
    const profile = await this.requireActive(user);
    try {
      const saved = await this.dataSource.transaction(async (m) => {
        // Lock check first, so a locked tip says "locked" rather than
        // "kickoff too soon".
        const tip = await this.lockOwnTip(m, profile.id, id);
        const next = this.clean(dto);
        await this.assertNoDuplicate(m, profile.id, next, tip.id);
        Object.assign(tip, next, { isVip: false });
        return m.getRepository(Tip).save(tip);
      });
      await this.invalidate();
      return toOwnTipView(saved);
    } catch (e) {
      if (isUniqueViolation(e, 'UQ_tips_tipster_dup'))
        throw new ConflictException(
          'You already posted this pick for this match',
        );
      throw e;
    }
  }

  async deleteTip(user: User, id: string): Promise<void> {
    const profile = await this.requireActive(user);
    await this.dataSource.transaction(async (m) => {
      const tip = await this.lockOwnTip(m, profile.id, id);
      await m.getRepository(Tip).delete({ id: tip.id });
    });
    await this.invalidate();
  }

  // ===========================================================================
  // stats
  // ===========================================================================

  /** Exact stats from every tip of one tipster. */
  async statsFor(tipsterId: string): Promise<TipsterStats> {
    const rows = await this.tips.find({
      select: ['status', 'odds', 'kickoffTime'],
      where: { tipsterId },
    });
    return computeStats(rows, RANKED_MIN_SETTLED);
  }

  // ===========================================================================
  // public pages (active tipsters only; never userId, email or phone)
  // ===========================================================================

  async listPublic(
    sort: TipsterSort = 'profit',
    page = 1,
    limit = 20,
  ): Promise<Paginated<TipsterListItem>> {
    const key = await this.cacheKey('list', sort, page, limit);
    const hit = await this.cache.get<Paginated<TipsterListItem>>(key);
    if (hit) return hit;

    const order =
      sort === 'winRate'
        ? `CASE WHEN won + lost > 0 THEN won::float8 / (won + lost) END DESC NULLS LAST, (won + lost) DESC`
        : sort === 'tips'
          ? `total DESC`
          : `profit DESC`;
    const offset = (page - 1) * limit;
    const [rows, [count]] = await Promise.all([
      this.dataSource.query<
        Array<
          TipsterAggregate & {
            id: string;
            handle: string;
            displayName: string;
            leagues: string[];
            approvedAt: Date | null;
          }
        >
      >(
        `WITH agg AS (
           SELECT tp.id, tp.handle, tp."displayName", tp.leagues, tp."approvedAt",
                  count(t.id)::int AS total,
                  (count(t.id) FILTER (WHERE t.status = 'pending'))::int AS pending,
                  (count(t.id) FILTER (WHERE t.status = 'won'))::int AS won,
                  (count(t.id) FILTER (WHERE t.status = 'lost'))::int AS lost,
                  (count(t.id) FILTER (WHERE t.status = 'void'))::int AS "void",
                  COALESCE(sum(CASE WHEN t.status = 'won' THEN t.odds - 1
                                    WHEN t.status = 'lost' THEN -1 ELSE 0 END), 0)::float8 AS profit,
                  COALESCE(sum(t.odds) FILTER (WHERE t.status IN ('won', 'lost')), 0)::float8 AS "oddsSum"
             FROM tipster_profiles tp
             LEFT JOIN tips t ON t."tipsterId" = tp.id
            WHERE tp.status = 'active'
            GROUP BY tp.id
         )
         SELECT * FROM agg
          ORDER BY (won + lost >= $1) DESC, ${order}, total DESC, handle ASC
          LIMIT $2 OFFSET $3`,
        [RANKED_MIN_SETTLED, limit, offset],
      ),
      this.dataSource.query<Array<{ total: number; ranked: number }>>(
        `SELECT count(*)::int AS total,
                (count(*) FILTER (WHERE s.settled >= $1))::int AS ranked
           FROM tipster_profiles tp
           LEFT JOIN LATERAL (
             SELECT count(*) AS settled FROM tips t
              WHERE t."tipsterId" = tp.id AND t.status IN ('won', 'lost')
           ) s ON true
          WHERE tp.status = 'active'`,
        [RANKED_MIN_SETTLED],
      ),
    ]);
    const forms = await this.recentResults(rows.map((r) => r.id));
    const data: TipsterListItem[] = rows.map((r, i) => {
      const stats = finishStats(
        {
          total: Number(r.total),
          pending: Number(r.pending),
          won: Number(r.won),
          lost: Number(r.lost),
          void: Number(r.void),
          profit: Number(r.profit),
          oddsSum: Number(r.oddsSum),
        },
        forms.get(r.id) ?? [],
        RANKED_MIN_SETTLED,
      );
      return {
        handle: r.handle,
        displayName: r.displayName,
        leagues: r.leagues ?? [],
        memberSince: r.approvedAt,
        rank: stats.isNew ? null : offset + i + 1,
        stats,
      };
    });
    const total = Number(count?.total ?? 0);
    const result = { data, meta: pageMeta(total, page, limit) };
    await this.cache.set(key, result, TIPSTERS_CACHE_TTL_MS);
    return result;
  }

  /** Last 10 results (newest first) per tipster, for the form column. */
  private async recentResults(ids: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!ids.length) return out;
    const rows = await this.dataSource.query<
      Array<{ tipsterId: string; status: string }>
    >(
      `SELECT "tipsterId", status FROM (
         SELECT "tipsterId", status::text AS status,
                row_number() OVER (PARTITION BY "tipsterId" ORDER BY "kickoffTime" DESC, id DESC) AS rn
           FROM tips
          WHERE "tipsterId" = ANY($1::uuid[]) AND status <> 'pending'
       ) x WHERE rn <= 10 ORDER BY "tipsterId", rn`,
      [ids],
    );
    for (const r of rows) {
      const list = out.get(r.tipsterId) ?? [];
      list.push(r.status);
      out.set(r.tipsterId, list);
    }
    return out;
  }

  async getPublic(handle: string, page = 1, limit = 20) {
    const h = String(handle ?? '').toLowerCase();
    const key = await this.cacheKey('profile', h, page, limit);
    const hit = await this.cache.get<unknown>(key);
    if (hit) return hit;

    // suspended, pending and rejected tipsters have no public page
    const p = await this.profiles.findOne({
      where: { handle: h, status: TipsterStatus.ACTIVE },
    });
    if (!p) throw new NotFoundException('Tipster not found');
    const [stats, upcoming, [history, total]] = await Promise.all([
      this.statsFor(p.id),
      this.tips.find({
        select: [...TIP_FIELDS],
        where: { tipsterId: p.id, status: TipStatus.PENDING },
        order: { kickoffTime: 'ASC', id: 'ASC' },
        take: 200,
      }),
      this.tips
        .createQueryBuilder('tip')
        .select(TIP_FIELDS.map((f) => `tip.${f}`))
        .where('tip.tipsterId = :id', { id: p.id })
        .andWhere('tip.status IN (:...settled)', { settled: SETTLED })
        .orderBy('tip.kickoffTime', 'DESC')
        .addOrderBy('tip.id', 'DESC')
        .skip((page - 1) * limit)
        .take(limit)
        .getManyAndCount(),
    ]);
    const result = {
      tipster: toPublic(p),
      stats,
      upcoming: upcoming.map(toTipView),
      history: {
        data: history.map(toTipView),
        meta: pageMeta(total, page, limit),
      },
    };
    await this.cache.set(key, result, TIPSTERS_CACHE_TTL_MS);
    return result;
  }

  // ===========================================================================
  // admin review
  // ===========================================================================

  async adminList(q: AdminTipstersQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const status = q.status ?? null;
    const [rows, counts] = await Promise.all([
      this.dataSource.query<Array<Record<string, unknown>>>(
        `SELECT tp.id, tp.handle, tp."displayName", tp.bio, tp.leagues, tp.status,
                tp."appliedAt", tp."reviewedAt", tp."approvedAt", tp."rejectionReason",
                tp."suspendedReason", tp."userId", u.email, u."emailVerifiedAt",
                count(t.id)::int AS "tipCount",
                (count(t.id) FILTER (WHERE t.status = 'pending' AND t."kickoffTime" <= now()))::int AS "awaitingResult",
                count(*) OVER ()::int AS "fullCount"
           FROM tipster_profiles tp
           JOIN users u ON u.id = tp."userId"
           LEFT JOIN tips t ON t."tipsterId" = tp.id
          WHERE ($1::text IS NULL OR tp.status::text = $1::text)
          GROUP BY tp.id, u.id
          ORDER BY CASE WHEN tp.status = 'pending' THEN tp."appliedAt" END ASC NULLS LAST,
                   tp."updatedAt" DESC
          LIMIT $2 OFFSET $3`,
        [status, limit, (page - 1) * limit],
      ),
      this.dataSource.query<Array<{ status: TipsterStatus; n: number }>>(
        `SELECT status, count(*)::int AS n FROM tipster_profiles GROUP BY status`,
      ),
    ]);
    const byStatus = Object.fromEntries(
      Object.values(TipsterStatus).map((s) => [
        s,
        Number(counts.find((c) => c.status === s)?.n ?? 0),
      ]),
    ) as Record<TipsterStatus, number>;
    const total = Number(rows[0]?.fullCount ?? (status ? byStatus[status] : 0));
    return {
      data: rows.map(({ fullCount: _f, ...r }) => {
        void _f;
        return r;
      }),
      meta: pageMeta(total, page, limit),
      counts: byStatus,
    };
  }

  async adminGet(id: string) {
    const p = await this.profiles.findOne({ where: { id } });
    if (!p) throw new NotFoundException('Tipster not found');
    const [user, stats, recent] = await Promise.all([
      this.dataSource.query<
        Array<{
          email: string | null;
          emailVerifiedAt: Date | null;
          createdAt: Date;
        }>
      >(
        `SELECT email, "emailVerifiedAt", "createdAt" FROM users WHERE id = $1`,
        [p.userId],
      ),
      this.statsFor(p.id),
      this.tips.find({
        select: [...TIP_FIELDS],
        where: { tipsterId: p.id },
        order: { kickoffTime: 'DESC', id: 'DESC' },
        take: 20,
      }),
    ]);
    return {
      profile: {
        ...toOwnProfile(p),
        userId: p.userId,
        reviewedById: p.reviewedById,
      },
      user: user[0] ?? null,
      stats,
      recentTips: recent.map((t) => toOwnTipView(t)),
    };
  }

  private async transition(
    admin: User,
    id: string,
    allowed: TipsterStatus[],
    next: TipsterStatus,
    patch: (p: TipsterProfile) => Partial<TipsterProfile>,
    role: 'grant' | 'remove' | 'none',
  ) {
    const saved = await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(TipsterProfile);
      const p = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!p) throw new NotFoundException('Tipster not found');
      if (!allowed.includes(p.status)) {
        throw new ConflictException(
          `This tipster is ${p.status}: that action is not available`,
        );
      }
      Object.assign(p, patch(p), {
        status: next,
        reviewedAt: new Date(),
        reviewedById: admin.id,
      });
      const out = await repo.save(p);
      if (role === 'grant') await this.grantRole(m, p.userId);
      if (role === 'remove') await this.removeRole(m, p.userId);
      return out;
    });
    await this.invalidate();
    return { profile: { ...toOwnProfile(saved), userId: saved.userId } };
  }

  private async grantRole(m: EntityManager, userId: string): Promise<void> {
    await m.query(
      `INSERT INTO roles (name, description) VALUES ('tipster', 'Approved tipster: may post free tips') ON CONFLICT (name) DO NOTHING`,
    );
    await m.query(
      `INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name = 'tipster' ON CONFLICT DO NOTHING`,
      [userId],
    );
  }

  private async removeRole(m: EntityManager, userId: string): Promise<void> {
    await m.query(
      `DELETE FROM user_roles WHERE user_id = $1 AND role_id IN (SELECT id FROM roles WHERE name = 'tipster')`,
      [userId],
    );
  }

  approve(admin: User, id: string) {
    return this.transition(
      admin,
      id,
      [TipsterStatus.PENDING, TipsterStatus.REJECTED],
      TipsterStatus.ACTIVE,
      (p) => ({
        approvedAt: p.approvedAt ?? new Date(),
        rejectionReason: null,
      }),
      'grant',
    );
  }

  reject(admin: User, id: string, reason: string) {
    return this.transition(
      admin,
      id,
      [TipsterStatus.PENDING],
      TipsterStatus.REJECTED,
      () => ({ rejectionReason: reason.trim() }),
      'remove',
    );
  }

  suspend(admin: User, id: string, reason: string) {
    return this.transition(
      admin,
      id,
      [TipsterStatus.ACTIVE],
      TipsterStatus.SUSPENDED,
      () => ({ suspendedReason: reason.trim() }),
      'remove',
    );
  }

  reinstate(admin: User, id: string) {
    return this.transition(
      admin,
      id,
      [TipsterStatus.SUSPENDED],
      TipsterStatus.ACTIVE,
      () => ({ suspendedReason: null }),
      'grant',
    );
  }
}
