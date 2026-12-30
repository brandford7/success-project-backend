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
import { TipsterTipEdit } from './entities/tipster-tip-edit.entity';
import { TipsterProfileEdit } from './entities/tipster-profile-edit.entity';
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
  checkTipsterEdit,
  checkTipsterTip,
  cleanLeagues,
  displayNameProblem,
  handleProblem,
  isLocked,
  leaguesProblem,
  lockTime,
  utcDayStart,
  type TipsterTipEdit as TipsterTipEditInput,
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
  /** When the tip was posted (server time): compare with the real kickoff. */
  postedAt: Date;
  /** Last edit by the tipster (pick, odds or reasoning), or null. */
  editedAt: Date | null;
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
  'createdAt',
] as const;

/** Unique per call in practice: milliseconds x 1000 + random 0-999 (stays below 2^53). */
const newGeneration = () =>
  Date.now() * 1000 + Math.floor(Math.random() * 1000);
/** Explicit, long life for the generation key (never 0 = the store's default ttl). */
const VERSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** resultNotes prefix of a tip voided with a strike (also how a repeat strike is refused). */
export const STRIKE_NOTE = 'Voided: posted after kick-off or wrong fixture.';
export const STRIKES_WARN_AT = 3;

const SETTLED = [TipStatus.WON, TipStatus.LOST, TipStatus.VOID];

function pageMeta(total: number, page: number, limit: number) {
  return { total, page, limit, totalPages: Math.ceil(total / limit) };
}

type TipRow = Pick<Tip, (typeof TIP_FIELDS)[number]>;

function toTipView(t: TipRow, editedAt: Date | null = null): TipsterTipView {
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
    postedAt: t.createdAt,
    editedAt,
  };
}

function toOwnTipView(
  t: TipRow,
  now = new Date(),
  editedAt: Date | null = null,
): OwnTipView {
  return {
    ...toTipView(t, editedAt),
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
    pendingDisplayName: p.pendingDisplayName ?? null,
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

  /**
   * Current tipster cache generation. Never a small counter with ttl 0: with the
   * in-memory store ttl 0 means "store default" (30 s), so the counter expired,
   * fell back to 0 and old entries were served again. A missing key starts a NEW
   * generation (a timestamp), so stale keys can never be matched again.
   */
  async cacheVersion(): Promise<number> {
    const v = await this.cache.get<number>(TIPSTERS_VERSION_KEY);
    if (typeof v === 'number') return v;
    const fresh = newGeneration();
    await this.cache.set(TIPSTERS_VERSION_KEY, fresh, VERSION_TTL_MS);
    return fresh;
  }

  private async cacheKey(...parts: unknown[]): Promise<string> {
    const [tv, sv] = await Promise.all([
      this.tipsService.cacheVersion(),
      this.cacheVersion(),
    ]);
    return `tipsters:${tv}:${sv}:${JSON.stringify(parts)}`;
  }

  /** Move to a new tipster generation; tip writes also move the tips generation (admin lists of tipster tips). */
  private async invalidate(tips = false): Promise<void> {
    const prev = (await this.cache.get<number>(TIPSTERS_VERSION_KEY)) ?? 0;
    await this.cache.set(
      TIPSTERS_VERSION_KEY,
      Math.max(newGeneration(), prev + 1),
      VERSION_TTL_MS,
    );
    if (tips) await this.tipsService.invalidateCache();
  }

  /** Latest tipster edit per tip id. */
  private async lastEdits(
    ids: string[],
    m: EntityManager = this.dataSource.manager,
  ): Promise<Map<string, Date>> {
    const out = new Map<string, Date>();
    if (!ids.length) return out;
    const rows = await m.query<Array<{ tipId: string; at: Date }>>(
      `SELECT "tipId", max("editedAt") AS at FROM tipster_tip_edits WHERE "tipId" = ANY($1::uuid[]) GROUP BY "tipId"`,
      [ids],
    );
    for (const r of rows) out.set(r.tipId, new Date(r.at));
    return out;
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
    // After approval: a new display name waits for admin review (the public
    // keeps the old one); bio and league edits go live and are logged.
    const log: Array<Partial<TipsterProfileEdit>> = [];
    if (p.approvedAt) {
      if (fields.displayName !== undefined) {
        const name = fields.displayName;
        delete fields.displayName;
        if (name === p.displayName) {
          fields.pendingDisplayName = null;
        } else if (name !== p.pendingDisplayName) {
          fields.pendingDisplayName = name;
          log.push({
            field: 'displayName',
            action: 'requested',
            oldValue: p.displayName,
            newValue: name,
          });
        }
      }
      if (fields.bio !== undefined && fields.bio !== (p.bio ?? ''))
        log.push({
          field: 'bio',
          action: 'live',
          oldValue: p.bio ?? '',
          newValue: fields.bio,
        });
      if (
        fields.leagues !== undefined &&
        fields.leagues.join('|') !== (p.leagues ?? []).join('|')
      )
        log.push({
          field: 'leagues',
          action: 'live',
          oldValue: (p.leagues ?? []).join(', '),
          newValue: fields.leagues.join(', '),
        });
    }
    try {
      const saved = await this.dataSource.transaction(async (m) => {
        const out = await m
          .getRepository(TipsterProfile)
          .save(Object.assign(p, fields));
        if (log.length)
          await m
            .getRepository(TipsterProfileEdit)
            .insert(log.map((l) => ({ ...l, profileId: p.id })));
        return out;
      });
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
    // every post counts, including tips deleted afterwards
    const [row] = await m.query<Array<{ n: number }>>(
      `SELECT count AS n FROM tipster_daily_posts WHERE "tipsterId" = $1 AND day = ($2::timestamptz AT TIME ZONE 'UTC')::date`,
      [tipsterId, utcDayStart()],
    );
    return Number(row?.n ?? 0);
  }

  private async countPost(m: EntityManager, tipsterId: string): Promise<void> {
    await m.query(
      `INSERT INTO tipster_daily_posts ("tipsterId", day, count)
       VALUES ($1, ($2::timestamptz AT TIME ZONE 'UTC')::date, 1)
       ON CONFLICT ("tipsterId", day) DO UPDATE SET count = tipster_daily_posts.count + 1`,
      [tipsterId, utcDayStart()],
    );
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
        await this.countPost(m, profile.id);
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
      await this.invalidate(true);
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
    const edits = await this.lastEdits(
      [...upcoming, ...settled].map((t) => t.id),
    );
    return {
      upcoming: upcoming.map((t) => toOwnTipView(t, now, edits.get(t.id))),
      settled: {
        data: settled.map((t) => toOwnTipView(t, now, edits.get(t.id))),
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

  /**
   * Only pick (same market), odds and reasoning can change, until the lock.
   * Match, league, kickoff and market are fixed once posted (sending them back
   * unchanged is fine). Every change is logged in tipster_tip_edits.
   */
  async updateTip(
    user: User,
    id: string,
    dto: Partial<TipsterTipInput> & TipsterTipEditInput,
  ): Promise<OwnTipView> {
    const profile = await this.requireActive(user);
    try {
      const { saved, editedAt } = await this.dataSource.transaction(
        async (m) => {
          // lock check first, so a locked tip says "locked"
          const tip = await this.lockOwnTip(m, profile.id, id);
          this.assertFixedFields(tip, dto);
          const r = checkTipsterEdit(
            {
              category: tip.category,
              pick: tip.pick,
              odds: Number(tip.odds),
              reasoning: tip.reasoning ?? null,
            },
            { pick: dto.pick, odds: dto.odds, reasoning: dto.reasoning },
          );
          if ('problem' in r) throw new BadRequestException(r.problem);
          if (!Object.keys(r.changes).length) {
            const last = await this.lastEdits([tip.id], m);
            return { saved: tip, editedAt: last.get(tip.id) ?? null };
          }
          if (r.changes.pick)
            await this.assertNoDuplicate(
              m,
              profile.id,
              {
                match: tip.match,
                pick: r.next.pick,
                kickoffTime: tip.kickoffTime,
              },
              tip.id,
            );
          Object.assign(tip, r.next, { isVip: false });
          const out = await m.getRepository(Tip).save(tip);
          const edit = await m.getRepository(TipsterTipEdit).save(
            m.getRepository(TipsterTipEdit).create({
              tipId: tip.id,
              tipsterId: profile.id,
              changes: r.changes,
            }),
          );
          return { saved: out, editedAt: edit.editedAt };
        },
      );
      await this.invalidate(true);
      return toOwnTipView(saved, new Date(), editedAt);
    } catch (e) {
      if (isUniqueViolation(e, 'UQ_tips_tipster_dup'))
        throw new ConflictException(
          'You already posted this pick for this match',
        );
      throw e;
    }
  }

  /** Match, league, kickoff and market cannot change after posting. */
  private assertFixedFields(tip: Tip, dto: Partial<TipsterTipInput>): void {
    const norm = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
    const changed: string[] = [];
    if (dto.match !== undefined && norm(dto.match) !== norm(tip.match))
      changed.push('match');
    if (dto.league !== undefined && norm(dto.league) !== norm(tip.league))
      changed.push('league');
    if (
      dto.kickoffTime !== undefined &&
      new Date(dto.kickoffTime).getTime() !==
        new Date(tip.kickoffTime).getTime()
    )
      changed.push('kickoff');
    if (dto.category !== undefined) {
      const c = norm(dto.category);
      if (c !== norm(tip.category)) changed.push('market');
    }
    if (changed.length)
      throw new BadRequestException(
        `The ${changed.join(', ')} cannot change after posting: only the pick, odds and reasoning can. Delete the tip and post it again if the fixture is wrong`,
      );
  }

  async deleteTip(user: User, id: string): Promise<void> {
    const profile = await this.requireActive(user);
    await this.dataSource.transaction(async (m) => {
      const tip = await this.lockOwnTip(m, profile.id, id);
      await m.getRepository(Tip).delete({ id: tip.id });
    });
    await this.invalidate(true);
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
    const edits = await this.lastEdits(
      [...upcoming, ...history].map((t) => t.id),
    );
    const result = {
      tipster: toPublic(p),
      stats,
      upcoming: upcoming.map((t) => toTipView(t, edits.get(t.id) ?? null)),
      history: {
        data: history.map((t) => toTipView(t, edits.get(t.id) ?? null)),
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
        `SELECT tp.id, tp.handle, tp."displayName", tp."pendingDisplayName", tp.strikes, tp.bio, tp.leagues, tp.status,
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
    const [user, stats, recent, profileEdits] = await Promise.all([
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
      this.dataSource.getRepository(TipsterProfileEdit).find({
        where: { profileId: p.id },
        order: { editedAt: 'DESC' },
        take: 30,
      }),
    ]);
    const edits = await this.lastEdits(recent.map((t) => t.id));
    return {
      profile: {
        ...toOwnProfile(p),
        userId: p.userId,
        reviewedById: p.reviewedById,
        strikes: p.strikes ?? 0,
        lastStrikeReason: p.lastStrikeReason ?? null,
        lastStrikeAt: p.lastStrikeAt ?? null,
        considerSuspending: (p.strikes ?? 0) >= STRIKES_WARN_AT,
      },
      user: user[0] ?? null,
      stats,
      recentTips: recent.map((t) =>
        toOwnTipView(t, new Date(), edits.get(t.id) ?? null),
      ),
      profileEdits: profileEdits.map((e) => ({
        field: e.field,
        action: e.action,
        oldValue: e.oldValue,
        newValue: e.newValue,
        editedAt: e.editedAt,
      })),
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

  // ---------------------------------------------------------------------------
  // display-name review, strikes, sitemap
  // ---------------------------------------------------------------------------

  /** Approve or reject a tipster's requested display name. */
  async reviewName(admin: User, id: string, approve: boolean) {
    const saved = await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(TipsterProfile);
      const p = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!p) throw new NotFoundException('Tipster not found');
      if (!p.pendingDisplayName)
        throw new ConflictException('There is no name change to review');
      const requested = p.pendingDisplayName;
      await m.getRepository(TipsterProfileEdit).insert({
        profileId: p.id,
        field: 'displayName',
        action: approve ? 'approved' : 'rejected',
        oldValue: p.displayName,
        newValue: requested,
      });
      if (approve) p.displayName = requested;
      p.pendingDisplayName = null;
      p.reviewedAt = new Date();
      p.reviewedById = admin.id;
      return repo.save(p);
    });
    await this.invalidate();
    return { profile: { ...toOwnProfile(saved), userId: saved.userId } };
  }

  /**
   * Void a tipster tip as posted after kick-off or for a wrong fixture (through
   * the normal settle path) and record a strike on the tipster. No automatic
   * suspension: from 3 strikes the admin drawer suggests it.
   */
  async strike(admin: User, tipId: string, reason: string) {
    const tip = await this.tips.findOne({
      where: { id: tipId },
      select: ['id', 'tipsterId', 'status', 'resultNotes'],
    });
    if (!tip || !tip.tipsterId)
      throw new NotFoundException('Tipster tip not found');
    if (tip.resultNotes?.startsWith(STRIKE_NOTE))
      throw new ConflictException('This tip already has a strike');
    const why = reason.trim();
    await this.tipsService.updateStatus(tip.id, {
      status: TipStatus.VOID,
      resultNotes: `${STRIKE_NOTE} ${why}`.slice(0, 500),
    });
    // TypeORM returns [rows, affectedCount] for an UPDATE ... RETURNING on Postgres
    const res = await this.dataSource.query<unknown[]>(
      `UPDATE tipster_profiles
          SET strikes = strikes + 1, "lastStrikeReason" = $2, "lastStrikeAt" = now(), "updatedAt" = now()
        WHERE id = $1
        RETURNING strikes`,
      [tip.tipsterId, why.slice(0, 400)],
    );
    const rows = (Array.isArray(res[0]) ? res[0] : res) as Array<{
      strikes: number;
    }>;
    const row = rows[0];
    await this.invalidate(true);
    const strikes = Number(row?.strikes ?? 0);
    return {
      tipId: tip.id,
      status: TipStatus.VOID,
      strikes,
      considerSuspending: strikes >= STRIKES_WARN_AT,
    };
  }

  /** Active tipsters for the sitemap: handle and the last change (profile, tip or settlement). */
  async sitemap(): Promise<Array<{ handle: string; lastmod: string }>> {
    const key = await this.cacheKey('sitemap');
    const hit =
      await this.cache.get<Array<{ handle: string; lastmod: string }>>(key);
    if (hit) return hit;
    const rows = await this.dataSource.query<
      Array<{ handle: string; lastmod: Date }>
    >(
      `SELECT tp.handle, GREATEST(tp."updatedAt", COALESCE(max(t."updatedAt"), tp."updatedAt")) AS lastmod
         FROM tipster_profiles tp
         LEFT JOIN tips t ON t."tipsterId" = tp.id
        WHERE tp.status = 'active'
        GROUP BY tp.id
        ORDER BY tp.handle
        LIMIT 5000`,
    );
    const out = rows.map((r) => ({
      handle: r.handle,
      lastmod: new Date(r.lastmod).toISOString(),
    }));
    await this.cache.set(key, out, TIPSTERS_CACHE_TTL_MS);
    return out;
  }
}
