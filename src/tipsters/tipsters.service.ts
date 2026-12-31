import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  Not,
  Repository,
} from 'typeorm';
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
  LATE_POST_FLAG_MS,
  ODDS_MAX,
  ODDS_MIN,
  RANKED_MIN_SETTLED,
  SAME_TEAM_WINDOW_HOURS,
  STRIKE_NOTE,
  TIPSTERS_CACHE_TTL_MS,
  TIPSTERS_VERSION_KEY,
  USER_APPLIES_PER_MINUTE,
  USER_EDITS_PER_MINUTE,
  USER_POSTS_PER_MINUTE,
  USER_PROFILE_CHANGES_PER_MINUTE,
  WITHDRAW_WINDOW_MS,
  type TipsterSort,
} from './tipsters.constants';
import {
  bannedMessage,
  bannedPhrase,
  bioProblem,
  checkTipsterEdit,
  checkTipsterTip,
  cleanLeagues,
  cleanStoredText,
  displayNameProblem,
  fixtureKey,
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
import { fixtureTeamNames, sameFixture, sharedTeam } from './team-match';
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
  /** Last reasoning edit by the tipster, or null. */
  editedAt: Date | null;
  /** When an admin set the odds to the real price, or null. */
  oddsCorrectedAt: Date | null;
  /** An admin hid the reasoning: reasoning is null and old reasoning text is left out of the edit log. */
  reasoningHidden: boolean;
  /** Every change after posting, oldest first: who, which field, old and new value. */
  edits: TipEditEntry[];
}

export interface TipEditEntry {
  by: 'tipster' | 'admin';
  field: string;
  from: unknown;
  to: unknown;
  at: Date;
  /** admin drawer only: who acted (the admin's email) and why */
  adminName?: string | null;
  reason?: string | null;
}

/** Edit-log entries only admins see (the strike itself shows publicly as the void note). */
const ADMIN_ONLY_EDIT_FIELDS = new Set(['strike']);

/** Own live tips this close together count as one kickoff for the hedging check. */
export const SAME_KICKOFF_WINDOW_MS = 15 * 60_000;

export interface SameKickoffGroup {
  /** first and last kickoff in the group (equal when every kickoff is identical) */
  kickoffTime: Date;
  lastKickoffTime: Date;
  count: number;
  matches: string[];
}

/**
 * Groups a tipster's live tips whose kickoffs chain together in steps of 15
 * minutes or less (17:00, 17:05, 17:15 form one group), newest group first.
 * Only groups of two or more tips are returned.
 */
export function sameKickoffGroups(
  tips: Array<{ match: string; kickoffTime: Date | string }>,
): SameKickoffGroup[] {
  const sorted = tips
    .map((t) => ({ match: t.match, at: new Date(t.kickoffTime).getTime() }))
    .sort((a, b) => a.at - b.at);
  const groups: Array<typeof sorted> = [];
  for (const t of sorted) {
    const g = groups[groups.length - 1];
    if (g && t.at - g[g.length - 1].at <= SAME_KICKOFF_WINDOW_MS) g.push(t);
    else groups.push([t]);
  }
  return groups
    .filter((g) => g.length >= 2)
    .reverse()
    .map((g) => ({
      kickoffTime: new Date(g[0].at),
      lastKickoffTime: new Date(g[g.length - 1].at),
      count: g.length,
      matches: g.map((t) => t.match),
    }));
}

/** The tipster's own view of a tip: when it locks, until when it can be withdrawn. */
export interface OwnTipView extends TipsterTipView {
  locksAt: Date;
  locked: boolean;
  /** The end of the withdraw window: 10 minutes after posting, and never after the lock. */
  withdrawableUntil: Date;
}

export interface PublicTipster {
  handle: string;
  displayName: string;
  bio: string;
  leagues: string[];
  memberSince: Date | null;
  /** Tips the tipster withdrew (within 10 minutes of posting). */
  withdrawnCount: number;
}

export interface TipsterListItem extends Omit<
  PublicTipster,
  'bio' | 'withdrawnCount'
> {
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
  'oddsCorrectedAt',
  'reasoningHiddenAt',
] as const;

/** Unique per call in practice: milliseconds x 1000 + random 0-999 (stays below 2^53). */
const newGeneration = () =>
  Date.now() * 1000 + Math.floor(Math.random() * 1000);
/** Explicit, long life for the generation key (never 0 = the store's default ttl). */
const VERSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export { STRIKE_NOTE };
export const STRIKES_WARN_AT = 3;
const USER_LIMITS = {
  posts: {
    max: USER_POSTS_PER_MINUTE,
    message: 'Too many tips at once: wait a minute and try again',
  },
  edits: {
    max: USER_EDITS_PER_MINUTE,
    message: 'Too many changes at once: wait a minute and try again',
  },
  profile: {
    max: USER_PROFILE_CHANGES_PER_MINUTE,
    message: 'Too many profile changes at once: wait a minute and try again',
  },
  apply: {
    max: USER_APPLIES_PER_MINUTE,
    message: 'Too many attempts at once: wait a minute and try again',
  },
} as const;

/** A settle-page warning on a tipster tip. */
export interface SettleFlag {
  kind: 'kickoff-differs' | 'posted-near-kickoff' | 'same-kickoff';
  /** house tip, another tipster, or this tipster's own other tip(s) */
  source: 'house' | 'tipster' | 'own';
  kickoffTime: Date;
  /** same-kickoff: how many of the tipster's live tips kick off within 15 minutes of this one (itself included) */
  count?: number;
}

export const ONE_TIP_PER_MATCH =
  'You already posted a tip for this match: one tip per match, whatever the market (withdrawn tips count)';

const SETTLED = [TipStatus.WON, TipStatus.LOST, TipStatus.VOID];

function pageMeta(total: number, page: number, limit: number) {
  return { total, page, limit, totalPages: Math.ceil(total / limit) };
}

type TipRow = Pick<Tip, (typeof TIP_FIELDS)[number]>;

function toTipView(t: TipRow, edits: TipEditEntry[] = []): TipsterTipView {
  const own = edits.filter((e) => e.by === 'tipster');
  const hidden = !!t.reasoningHiddenAt;
  if (hidden)
    edits = edits.map((e) =>
      e.field === 'reasoning' ? { ...e, from: null, to: null } : e,
    );
  return {
    id: t.id,
    match: t.match,
    league: t.league,
    category: t.category,
    pick: t.pick,
    odds: Number(t.odds),
    reasoning: hidden ? null : (t.reasoning ?? null),
    kickoffTime: t.kickoffTime,
    status: t.status,
    homeScore: t.homeScore ?? null,
    awayScore: t.awayScore ?? null,
    resultNotes: t.resultNotes ?? null,
    isVip: false,
    postedAt: t.createdAt,
    editedAt: own.length ? own[own.length - 1].at : null,
    oddsCorrectedAt: t.oddsCorrectedAt ?? null,
    reasoningHidden: hidden,
    edits,
  };
}

/** Withdraw window: 10 minutes after posting, and never past the lock. */
export function withdrawableUntil(postedAt: Date, kickoff: Date): Date {
  return new Date(
    Math.min(
      new Date(postedAt).getTime() + WITHDRAW_WINDOW_MS,
      lockTime(kickoff).getTime(),
    ),
  );
}

function toOwnTipView(
  t: TipRow,
  now = new Date(),
  edits: TipEditEntry[] = [],
): OwnTipView {
  return {
    ...toTipView(t, edits),
    locksAt: lockTime(t.kickoffTime),
    locked: t.status !== TipStatus.PENDING || isLocked(t.kickoffTime, now),
    withdrawableUntil: withdrawableUntil(t.createdAt, t.kickoffTime),
  };
}

function toPublic(p: TipsterProfile, withdrawnCount = 0): PublicTipster {
  return {
    handle: p.handle,
    displayName: p.displayName,
    bio: p.bio ?? '',
    leagues: p.leagues ?? [],
    memberSince: p.approvedAt ?? null,
    withdrawnCount,
  };
}

/** The applicant's own view: status and the admin's reasons, never the reviewer. */
function toOwnProfile(p: TipsterProfile) {
  return {
    id: p.id,
    handle: p.handle,
    displayName: p.displayName,
    pendingDisplayName: p.pendingDisplayName ?? null,
    pendingBio: p.pendingBio ?? null,
    pendingLeagues: p.pendingLeagues ?? null,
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

  /** The edit log per tip id, oldest first, one entry per changed field. */
  /**
   * The edit log of each tip, oldest first. Public and tipster views never
   * say which admin acted and leave out admin-only entries (strikes); the
   * admin view (adminView) adds the admin's email and the reason.
   */
  private async editLog(
    ids: string[],
    m: EntityManager = this.dataSource.manager,
    adminView = false,
  ): Promise<Map<string, TipEditEntry[]>> {
    const out = new Map<string, TipEditEntry[]>();
    if (!ids.length) return out;
    const rows = await m.query<
      Array<{
        tipId: string;
        actor: string;
        changes: Record<string, { from: unknown; to: unknown }>;
        editedAt: Date;
        reason?: string | null;
        adminEmail?: string | null;
      }>
    >(
      `SELECT e."tipId", e.actor, e.changes, e."editedAt", e.reason, u.email AS "adminEmail"
         FROM tipster_tip_edits e LEFT JOIN users u ON u.id = e."adminId"
        WHERE e."tipId" = ANY($1::uuid[]) ORDER BY e."editedAt" ASC, e.id ASC`,
      [ids],
    );
    for (const r of rows) {
      const list = out.get(r.tipId) ?? [];
      for (const [field, c] of Object.entries(r.changes ?? {})) {
        if (!adminView && ADMIN_ONLY_EDIT_FIELDS.has(field)) continue;
        list.push({
          by: r.actor === 'admin' ? 'admin' : 'tipster',
          field,
          from: c?.from ?? null,
          to: c?.to ?? null,
          at: new Date(r.editedAt),
          ...(adminView && r.actor === 'admin'
            ? { adminName: r.adminEmail ?? null, reason: r.reason ?? null }
            : {}),
        });
      }
      out.set(r.tipId, list);
    }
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

  /** The first problem with any of the profile fields given, or null. */
  private profileTextProblem(fields: {
    handle?: string;
    displayName?: string;
    bio?: string | null;
    leagues?: string[] | null;
  }): string | null {
    if (fields.handle !== undefined) {
      const hp = handleProblem(fields.handle);
      if (hp) return hp;
    }
    if (fields.displayName !== undefined) {
      const dp = displayNameProblem(fields.displayName);
      if (dp) return dp;
    }
    const bp = bioProblem(fields.bio ?? undefined);
    if (bp) return bp;
    if (fields.leagues) {
      const lp = leaguesProblem(fields.leagues);
      if (lp) return lp;
    }
    const banned = bannedPhrase(
      fields.handle,
      fields.displayName,
      fields.bio,
      ...(fields.leagues ?? []),
    );
    return banned ? bannedMessage(banned) : null;
  }

  private checkProfileText(
    fields: Parameters<TipstersService['profileTextProblem']>[0],
  ): void {
    const problem = this.profileTextProblem(fields);
    if (problem) throw new BadRequestException(problem);
  }

  async apply(user: User, dto: ApplyTipsterDto) {
    if (!user.email || !user.isEmailVerified()) {
      throw new ForbiddenException(
        'Verify your email address before you apply: we use it to contact tipsters',
      );
    }
    await this.userRateLimit(user.id, 'apply');
    const leagues = cleanLeagues(dto.leagues);
    const fields = {
      handle: dto.handle,
      displayName: cleanStoredText(dto.displayName).trim(),
      bio: cleanStoredText(dto.bio ?? '').trim(),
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
    await this.userRateLimit(user.id, 'profile');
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
      fields.displayName = cleanStoredText(dto.displayName).trim();
    if (dto.bio !== undefined) fields.bio = cleanStoredText(dto.bio).trim();
    if (dto.leagues !== undefined) fields.leagues = cleanLeagues(dto.leagues);
    this.checkProfileText({
      handle: fields.handle,
      displayName: fields.displayName,
      bio: fields.bio,
      leagues: fields.leagues,
    });
    // After approval: a new display name, bio or league list waits for admin
    // review (the public keeps the old value until it is approved).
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
      if (fields.bio !== undefined) {
        const bio = fields.bio;
        delete fields.bio;
        if (bio === (p.bio ?? '')) {
          fields.pendingBio = null;
        } else if (bio !== p.pendingBio) {
          fields.pendingBio = bio;
          log.push({
            field: 'bio',
            action: 'requested',
            oldValue: p.bio ?? '',
            newValue: bio,
          });
        }
      }
      if (fields.leagues !== undefined) {
        const leagues = fields.leagues;
        delete fields.leagues;
        const same = (a: string[] | null | undefined) =>
          (a ?? []).join('|') === leagues.join('|');
        if (same(p.leagues)) {
          fields.pendingLeagues = null;
        } else if (!p.pendingLeagues || !same(p.pendingLeagues)) {
          fields.pendingLeagues = leagues;
          log.push({
            field: 'leagues',
            action: 'requested',
            oldValue: (p.leagues ?? []).join(', '),
            newValue: leagues.join(', '),
          });
        }
      }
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
    // every post counts, including tips withdrawn afterwards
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

  /**
   * One tip per match, whatever the market or pick: the same fixture key
   * (team order, accents, "FC" and the like ignored) within a day either side
   * of the kickoff. Withdrawn tips count too, so a withdrawn pick cannot be
   * swapped for the other side. The unique index UQ_tips_tipster_fixture
   * backs this up for concurrent posts on the same kickoff day.
   */
  private async assertOneTipPerMatch(
    m: EntityManager,
    tipsterId: string,
    tip: { fixtureKey: string; match: string; kickoffTime: Date },
  ): Promise<void> {
    const rows = await m.query<unknown[]>(
      `SELECT 1 FROM tips
        WHERE "tipsterId" = $1 AND "fixtureKey" = $2
          AND "kickoffTime" BETWEEN $3::timestamptz - interval '36 hours'
                                AND $3::timestamptz + interval '36 hours'
        LIMIT 1`,
      [tipsterId, tip.fixtureKey, tip.kickoffTime],
    );
    if (rows.length) throw new ConflictException(ONE_TIP_PER_MATCH);
    await this.assertNoSameTeam(m, tipsterId, tip);
  }

  /**
   * Same team within 36 hours: a tipster cannot post a second tip involving
   * either team of this one while another of their tips with that team kicks
   * off within 36 hours either side, whatever the spelling ("Man Utd",
   * "Manchester United (ENG)", "Spurs" / "Tottenham": team-match.ts). Stops
   * hedging one match under several names, and a fake kickoff a day away.
   * Different names at the identical kickoff ("The Red Devils vs The Reds")
   * are flagged for the admin by settleChecks and the admin drawer. Withdrawn tips count, as for the exact fixture (round 2): withdrawing
   * a tip cannot be used to post the other side under another name.
   */
  private async assertNoSameTeam(
    m: EntityManager,
    tipsterId: string,
    tip: { match: string; kickoffTime: Date },
  ): Promise<void> {
    const rows = await m.query<Array<{ match: string }>>(
      `SELECT match FROM tips
        WHERE "tipsterId" = $1
          AND "kickoffTime" BETWEEN $2::timestamptz - interval '${SAME_TEAM_WINDOW_HOURS} hours'
                                AND $2::timestamptz + interval '${SAME_TEAM_WINDOW_HOURS} hours'
        LIMIT 200`,
      [tipsterId, tip.kickoffTime],
    );
    for (const r of rows) {
      const team = sharedTeam(tip.match, r.match);
      if (team)
        throw new ConflictException(
          `You already have a tip involving ${team} around this time. One tip per team within ${SAME_TEAM_WINDOW_HOURS} hours (withdrawn tips count)`,
        );
    }
  }

  /**
   * Attempts per user per minute (the controller throttle is per IP: users
   * behind one carrier IP share it). Counted before any text check runs.
   */
  private async userRateLimit(
    userId: string,
    kind: keyof typeof USER_LIMITS = 'posts',
  ): Promise<void> {
    const { max, message } = USER_LIMITS[kind];
    const key = `tipsters:${kind}:${userId}:${Math.floor(Date.now() / 60_000)}`;
    const n = ((await this.cache.get<number>(key)) ?? 0) + 1;
    await this.cache.set(key, n, 60_000);
    if (n > max) throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
  }

  private clean(dto: TipsterTipInput) {
    const r = checkTipsterTip(dto);
    if ('problem' in r) throw new BadRequestException(r.problem);
    return r.tip;
  }

  async postTip(user: User, dto: TipsterTipInput): Promise<OwnTipView> {
    const profile = await this.requireActive(user);
    await this.userRateLimit(user.id);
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
        await this.assertOneTipPerMatch(m, profile.id, tip);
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
      if (isUniqueViolation(e, 'UQ_tips_tipster_fixture'))
        throw new ConflictException(ONE_TIP_PER_MATCH);
      throw e;
    }
  }

  async listMyTips(user: User, page = 1, limit = 20) {
    const p = await this.findByUser(user.id);
    if (!p) throw new NotFoundException('You have not applied to be a tipster');
    const [upcoming, [settled, total]] = await Promise.all([
      this.tips.find({
        select: [...TIP_FIELDS],
        where: {
          tipsterId: p.id,
          status: TipStatus.PENDING,
          withdrawnAt: IsNull(),
        },
        order: { kickoffTime: 'ASC', id: 'ASC' },
        take: 200,
      }),
      this.settledPage(p.id, page, limit),
    ]);
    const now = new Date();
    const edits = await this.editLog(
      [...upcoming, ...settled].map((t) => t.id),
    );
    return {
      upcoming: upcoming.map((t) =>
        toOwnTipView(t, now, edits.get(t.id) ?? []),
      ),
      settled: {
        data: settled.map((t) => toOwnTipView(t, now, edits.get(t.id) ?? [])),
        meta: pageMeta(total, page, limit),
      },
    };
  }

  /** Settled, not withdrawn tips of one tipster, newest kickoff first. */
  private settledPage(tipsterId: string, page: number, limit: number) {
    return this.tips
      .createQueryBuilder('tip')
      .select(TIP_FIELDS.map((f) => `tip.${f}`))
      .where('tip.tipsterId = :id', { id: tipsterId })
      .andWhere('tip.status IN (:...settled)', { settled: SETTLED })
      .andWhere('tip.withdrawnAt IS NULL')
      .orderBy('tip.kickoffTime', 'DESC')
      .addOrderBy('tip.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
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
    if (tip.withdrawnAt)
      throw new ConflictException('You withdrew this tip: it cannot change');
    if (tip.status !== TipStatus.PENDING || isLocked(tip.kickoffTime)) {
      throw new ConflictException(
        'This tip is locked: tips cannot change from 5 minutes before kickoff',
      );
    }
    return tip;
  }

  /**
   * Only the reasoning can change, until the lock. Match, league, kickoff,
   * market, pick and odds are fixed once posted (sending them back unchanged
   * is fine). Every change is logged in tipster_tip_edits and shown publicly.
   */
  async updateTip(
    user: User,
    id: string,
    dto: Partial<TipsterTipInput> & TipsterTipEditInput,
  ): Promise<OwnTipView> {
    const profile = await this.requireActive(user);
    await this.userRateLimit(user.id, 'edits');
    const { saved, edits } = await this.dataSource.transaction(async (m) => {
      // lock check first, so a locked tip says "locked"
      const tip = await this.lockOwnTip(m, profile.id, id);
      if (tip.reasoningHiddenAt)
        throw new ConflictException(
          'An admin hid the reasoning on this tip: it cannot be edited',
        );
      this.assertFixedFields(tip, dto);
      const r = checkTipsterEdit(
        {
          category: tip.category,
          pick: tip.pick,
          odds: Number(tip.odds),
          reasoning: tip.reasoning ?? null,
          match: tip.match,
          league: tip.league,
        },
        { pick: dto.pick, odds: dto.odds, reasoning: dto.reasoning },
      );
      if ('problem' in r) throw new BadRequestException(r.problem);
      if (Object.keys(r.changes).length) {
        tip.reasoning = r.next.reasoning;
        tip.isVip = false;
        await m.getRepository(Tip).save(tip);
        const edits = m.getRepository(TipsterTipEdit);
        await edits.save(
          edits.create({
            tipId: tip.id,
            tipsterId: profile.id,
            actor: 'tipster',
            changes: r.changes,
          }),
        );
      }
      const log = await this.editLog([tip.id], m);
      return { saved: tip, edits: log.get(tip.id) ?? [] };
    });
    await this.invalidate(true);
    return toOwnTipView(saved, new Date(), edits);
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
        `The ${changed.join(', ')} cannot change after posting: only the reasoning can. Withdraw the tip within 10 minutes of posting if it is wrong`,
      );
  }

  /**
   * Withdraw a tip: only within 10 minutes of posting and before the lock.
   * Never a hard delete: the tip stays (hidden from lists and stats), still
   * counts for the daily cap and for "one tip per match", and the public
   * profile shows how many tips the tipster withdrew.
   */
  async withdrawTip(user: User, id: string): Promise<{ withdrawnAt: Date }> {
    const profile = await this.requireActive(user);
    await this.userRateLimit(user.id, 'edits');
    const at = await this.dataSource.transaction(async (m) => {
      const tip = await this.lockOwnTip(m, profile.id, id);
      const now = new Date();
      if (now > withdrawableUntil(tip.createdAt, tip.kickoffTime))
        throw new ConflictException(
          'Tips can be withdrawn only within 10 minutes of posting. This one stays and will be settled',
        );
      tip.withdrawnAt = now;
      await m.getRepository(Tip).save(tip);
      return now;
    });
    await this.invalidate(true);
    return { withdrawnAt: at };
  }

  // ===========================================================================
  // stats
  // ===========================================================================

  /** Exact stats from every tip of one tipster. */
  async statsFor(tipsterId: string): Promise<TipsterStats> {
    const rows = await this.tips.find({
      select: ['status', 'odds', 'kickoffTime'],
      where: { tipsterId, withdrawnAt: IsNull() },
    });
    return computeStats(rows, RANKED_MIN_SETTLED);
  }

  // ===========================================================================
  // public pages (active tipsters only; never userId, email or phone)
  // ===========================================================================

  async listPublic(
    sort: TipsterSort = 'winRate',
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
             LEFT JOIN tips t ON t."tipsterId" = tp.id AND t."withdrawnAt" IS NULL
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
                AND t."withdrawnAt" IS NULL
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
            AND "withdrawnAt" IS NULL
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
    const [stats, upcoming, [history, total], withdrawn] = await Promise.all([
      this.statsFor(p.id),
      this.tips.find({
        select: [...TIP_FIELDS],
        where: {
          tipsterId: p.id,
          status: TipStatus.PENDING,
          withdrawnAt: IsNull(),
        },
        order: { kickoffTime: 'ASC', id: 'ASC' },
        take: 200,
      }),
      this.settledPage(p.id, page, limit),
      this.tips.count({
        where: { tipsterId: p.id, withdrawnAt: Not(IsNull()) },
      }),
    ]);
    // a page past the end does not exist (page 1 always does, even when empty)
    if (page > 1 && page > Math.ceil(total / limit))
      throw new NotFoundException('That page does not exist');
    const edits = await this.editLog(
      [...upcoming, ...history].map((t) => t.id),
    );
    const result = {
      tipster: toPublic(p, withdrawn),
      stats,
      upcoming: upcoming.map((t) => toTipView(t, edits.get(t.id) ?? [])),
      history: {
        data: history.map((t) => toTipView(t, edits.get(t.id) ?? [])),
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
        `SELECT tp.id, tp.handle, tp."displayName", tp."pendingDisplayName", tp."pendingBio", tp."pendingLeagues", tp.strikes, tp.bio, tp.leagues, tp.status,
                tp."appliedAt", tp."reviewedAt", tp."approvedAt", tp."rejectionReason",
                tp."suspendedReason", tp."userId", u.email, u."emailVerifiedAt",
                (count(t.id) FILTER (WHERE t."withdrawnAt" IS NULL))::int AS "tipCount",
                (count(t.id) FILTER (WHERE t.status = 'pending' AND t."kickoffTime" <= now() AND t."withdrawnAt" IS NULL))::int AS "awaitingResult",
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
        select: [...TIP_FIELDS, 'withdrawnAt'],
        where: { tipsterId: p.id },
        order: { kickoffTime: 'DESC', id: 'DESC' },
        take: 20,
      }),
      this.dataSource.query<
        Array<{
          field: string;
          action: string;
          oldValue: string | null;
          newValue: string | null;
          editedAt: Date;
          adminEmail: string | null;
        }>
      >(
        `SELECT e.field, e.action, e."oldValue", e."newValue", e."editedAt", u.email AS "adminEmail"
           FROM tipster_profile_edits e LEFT JOIN users u ON u.id = e."adminId"
          WHERE e."profileId" = $1 ORDER BY e."editedAt" DESC LIMIT 30`,
        [p.id],
      ),
    ]);
    const edits = await this.editLog(
      recent.map((t) => t.id),
      undefined,
      true,
    );
    const live = await this.dataSource.query<
      Array<{ match: string; kickoffTime: Date }>
    >(
      `SELECT match, "kickoffTime" FROM tips
        WHERE "tipsterId" = $1 AND "withdrawnAt" IS NULL
        ORDER BY "kickoffTime" DESC LIMIT 500`,
      [p.id],
    );
    const sameKickoff = sameKickoffGroups(live).slice(0, 20);
    const withdrawnCount = await this.tips.count({
      where: { tipsterId: p.id, withdrawnAt: Not(IsNull()) },
    });
    return {
      profile: {
        ...toOwnProfile(p),
        userId: p.userId,
        reviewedById: p.reviewedById,
        strikes: p.strikes ?? 0,
        lastStrikeReason: p.lastStrikeReason ?? null,
        lastStrikeAt: p.lastStrikeAt ?? null,
        considerSuspending: (p.strikes ?? 0) >= STRIKES_WARN_AT,
        withdrawnCount,
      },
      user: user[0] ?? null,
      stats,
      /** two or more live tips at the identical kickoff: check for hedging under other names */
      sameKickoff,
      recentTips: recent.map((t) => ({
        ...toOwnTipView(t, new Date(), edits.get(t.id) ?? []),
        withdrawnAt: t.withdrawnAt ?? null,
        // the admin still sees what was hidden
        hiddenReasoning: t.reasoningHiddenAt ? (t.reasoning ?? null) : null,
      })),
      profileEdits: profileEdits.map((e) => ({
        field: e.field,
        action: e.action,
        oldValue: e.oldValue,
        newValue: e.newValue,
        editedAt: e.editedAt,
        adminName: e.adminEmail ?? null,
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

  /**
   * Approval re-runs every profile check (the rules may have tightened since
   * the application) and refuses with the problem, so the admin can reject.
   */
  approve(admin: User, id: string) {
    return this.transition(
      admin,
      id,
      [TipsterStatus.PENDING, TipsterStatus.REJECTED],
      TipsterStatus.ACTIVE,
      (p) => {
        const problem = this.profileTextProblem({
          handle: p.handle,
          displayName: p.displayName,
          bio: p.bio ?? '',
          leagues: p.leagues ?? [],
        });
        if (problem)
          throw new BadRequestException(
            `Cannot approve: ${problem}. Reject the application with this reason instead`,
          );
        return {
          approvedAt: p.approvedAt ?? new Date(),
          rejectionReason: null,
        };
      },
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

  /**
   * Approve or reject a tipster's waiting profile changes (display name, bio,
   * leagues) together. Approval re-runs the text checks on what goes live.
   */
  async reviewChanges(admin: User, id: string, approve: boolean) {
    const saved = await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(TipsterProfile);
      const p = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!p) throw new NotFoundException('Tipster not found');
      const name = p.pendingDisplayName ?? null;
      const bio = p.pendingBio ?? null;
      const leagues = p.pendingLeagues ?? null;
      if (name === null && bio === null && leagues === null)
        throw new ConflictException('There are no profile changes to review');
      if (approve) {
        const problem = this.profileTextProblem({
          displayName: name ?? undefined,
          bio: bio ?? undefined,
          leagues: leagues ?? undefined,
        });
        if (problem)
          throw new BadRequestException(
            `Cannot approve: ${problem}. Reject the change instead`,
          );
      }
      const action = approve ? 'approved' : 'rejected';
      const log: Array<Partial<TipsterProfileEdit>> = [];
      if (name !== null) {
        log.push({
          field: 'displayName',
          action,
          oldValue: p.displayName,
          newValue: name,
        });
        if (approve) p.displayName = name;
      }
      if (bio !== null) {
        log.push({
          field: 'bio',
          action,
          oldValue: p.bio ?? '',
          newValue: bio,
        });
        if (approve) p.bio = bio;
      }
      if (leagues !== null) {
        log.push({
          field: 'leagues',
          action,
          oldValue: (p.leagues ?? []).join(', '),
          newValue: leagues.join(', '),
        });
        if (approve) p.leagues = leagues;
      }
      await m
        .getRepository(TipsterProfileEdit)
        .insert(log.map((l) => ({ ...l, profileId: p.id, adminId: admin.id })));
      p.pendingDisplayName = null;
      p.pendingBio = null;
      p.pendingLeagues = null;
      p.reviewedAt = new Date();
      p.reviewedById = admin.id;
      return repo.save(p);
    });
    await this.invalidate();
    return { profile: { ...toOwnProfile(saved), userId: saved.userId } };
  }

  /**
   * Set a tipster tip's odds to the real market price (a tipster cannot change
   * odds after posting). Logged with the reason; the public tip shows
   * "Odds corrected by admin" and stats use the corrected price.
   */
  async correctOdds(admin: User, tipId: string, odds: number, reason: string) {
    const out = await this.dataSource.transaction(async (m) => {
      const tip = await m.getRepository(Tip).findOne({
        where: { id: tipId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!tip || !tip.tipsterId)
        throw new NotFoundException('Tipster tip not found');
      if (tip.withdrawnAt)
        throw new ConflictException('The tipster withdrew this tip');
      if (tip.status !== TipStatus.PENDING)
        throw new ConflictException(
          'This tip is already settled: odds can only be corrected before it is settled',
        );
      const next = Math.round(Number(odds) * 100) / 100;
      if (!Number.isFinite(next) || next < ODDS_MIN || next > ODDS_MAX)
        throw new BadRequestException(
          `Odds must be between ${ODDS_MIN} and ${ODDS_MAX}`,
        );
      const prev = Number(tip.odds);
      if (next === prev)
        throw new BadRequestException('Those are already the odds on the tip');
      tip.odds = next;
      tip.oddsCorrectedAt = new Date();
      await m.getRepository(Tip).save(tip);
      await m.getRepository(TipsterTipEdit).insert({
        tipId: tip.id,
        tipsterId: tip.tipsterId,
        actor: 'admin',
        adminId: admin.id,
        reason: reason.trim().slice(0, 400),
        changes: { odds: { from: prev, to: next } },
      });
      return {
        tipId: tip.id,
        odds: next,
        previousOdds: prev,
        oddsCorrectedAt: tip.oddsCorrectedAt,
      };
    });
    await this.invalidate(true);
    return out;
  }

  /**
   * Hide the reasoning of a tipster tip (contact details, hype or abuse the
   * filters missed). Logged with the reason in the edit log; the public tip
   * shows "Reasoning hidden by admin" and the edit log leaves out old
   * reasoning text. The tipster cannot edit it afterwards.
   */
  async hideReasoning(admin: User, tipId: string, reason: string) {
    const out = await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(Tip);
      const tip = await repo.findOne({
        where: { id: tipId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!tip || !tip.tipsterId)
        throw new NotFoundException('Tipster tip not found');
      if (tip.withdrawnAt)
        throw new ConflictException('The tipster withdrew this tip');
      if (tip.reasoningHiddenAt)
        throw new ConflictException('The reasoning is already hidden');
      if (!tip.reasoning)
        throw new BadRequestException('This tip has no reasoning to hide');
      tip.reasoningHiddenAt = new Date();
      await repo.save(tip);
      await m.getRepository(TipsterTipEdit).insert({
        tipId: tip.id,
        tipsterId: tip.tipsterId,
        actor: 'admin',
        adminId: admin.id,
        reason: reason.trim().slice(0, 400),
        changes: { reasoningHidden: { from: false, to: true } },
      });
      return { tipId: tip.id, reasoningHiddenAt: tip.reasoningHiddenAt };
    });
    await this.invalidate(true);
    return out;
  }

  /**
   * Checks for the settle page, per tipster tip: the posted time, the kickoff
   * the tipster gave, and warnings when another source (a house tip or another
   * tipster) has the same fixture with a different kickoff, or a kickoff within
   * 2 hours of the posted time (or before it). "The same fixture" is the same
   * fixture key, or both teams the same under another spelling (team-match.ts),
   * within 36 hours.
   */
  async settleChecks(ids: string[]) {
    const uniq = [...new Set(ids)].slice(0, 200);
    if (!uniq.length) return { data: [] };
    const tips = await this.tips.find({
      select: [
        'id',
        'match',
        'kickoffTime',
        'createdAt',
        'tipsterId',
        'fixtureKey',
      ],
      where: { id: In(uniq), tipsterId: Not(IsNull()) },
    });
    if (!tips.length) return { data: [] };
    const times = tips.map((t) => new Date(t.kickoffTime).getTime());
    const windowMs = SAME_TEAM_WINDOW_HOURS * 3_600_000;
    const from = new Date(Math.min(...times) - windowMs);
    const to = new Date(Math.max(...times) + windowMs);
    const others = await this.dataSource.query<
      Array<{
        id: string;
        match: string;
        kickoffTime: Date;
        tipsterId: string | null;
        fixtureKey: string | null;
      }>
    >(
      `SELECT id, match, "kickoffTime", "tipsterId", "fixtureKey" FROM tips
        WHERE "kickoffTime" BETWEEN $1 AND $2 AND "withdrawnAt" IS NULL`,
      [from, to],
    );
    const keyed = others.map((o) => ({
      ...o,
      key: o.fixtureKey ?? fixtureKey(o.match),
      teams: fixtureTeamNames(o.match),
      at: new Date(o.kickoffTime).getTime(),
    }));
    const data = tips.map((t) => {
      const key = t.fixtureKey ?? fixtureKey(t.match);
      const teams = fixtureTeamNames(t.match);
      const kickoff = new Date(t.kickoffTime).getTime();
      const posted = new Date(t.createdAt).getTime();
      const flags: SettleFlag[] = [];
      // the tipster's own live tips within 15 minutes of this kickoff, whatever the names ("MUN vs LIV")
      const sameKickoff = keyed.filter(
        (o) =>
          o.tipsterId === t.tipsterId &&
          Math.abs(o.at - kickoff) <= SAME_KICKOFF_WINDOW_MS,
      ).length;
      if (sameKickoff >= 2)
        flags.push({
          kind: 'same-kickoff',
          source: 'own',
          kickoffTime: new Date(kickoff),
          count: sameKickoff,
        });
      for (const o of keyed) {
        if (o.id === t.id) continue;
        if (Math.abs(o.at - kickoff) > windowMs) continue; // another meeting
        if (!(key && o.key === key) && !sameFixture(teams, o.teams)) continue;
        const source = !o.tipsterId
          ? 'house'
          : o.tipsterId === t.tipsterId
            ? 'own'
            : 'tipster';
        if (o.at !== kickoff)
          flags.push({
            kind: 'kickoff-differs',
            source,
            kickoffTime: new Date(o.at),
          });
        if (o.at - posted <= LATE_POST_FLAG_MS)
          flags.push({
            kind: 'posted-near-kickoff',
            source,
            kickoffTime: new Date(o.at),
          });
      }
      // one line per kind + source + kickoff (several house tips on one fixture said the same thing)
      const seen = new Set<string>();
      const unique = flags.filter((f) => {
        const k = `${f.kind}|${f.source}|${f.kickoffTime.getTime()}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      return {
        tipId: t.id,
        postedAt: t.createdAt,
        tipsterKickoff: t.kickoffTime,
        flagged: unique.length > 0,
        flags: unique,
      };
    });
    return { data };
  }

  /**
   * Void a tipster tip as posted after kick-off or for a wrong fixture (through
   * the normal settle path) and record a strike on the tipster. No automatic
   * suspension: from 3 strikes the admin drawer suggests it.
   */
  async strike(admin: User, tipId: string, reason: string) {
    const tip = await this.tips.findOne({
      where: { id: tipId },
      select: ['id', 'tipsterId', 'status', 'resultNotes', 'withdrawnAt'],
    });
    if (!tip || !tip.tipsterId)
      throw new NotFoundException('Tipster tip not found');
    if (tip.withdrawnAt)
      throw new ConflictException('The tipster withdrew this tip');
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
    // who struck it, for the admin drawer (never public)
    await this.dataSource.getRepository(TipsterTipEdit).insert({
      tipId: tip.id,
      tipsterId: tip.tipsterId,
      actor: 'admin',
      adminId: admin.id,
      reason: why.slice(0, 400),
      changes: { strike: { from: false, to: true } },
    });
    await this.invalidate(true);
    const strikes = Number(row?.strikes ?? 0);
    return {
      tipId: tip.id,
      status: TipStatus.VOID,
      strikes,
      considerSuspending: strikes >= STRIKES_WARN_AT,
    };
  }

  /** Active tipsters with at least one settled tip (no thin pages) for the sitemap: handle and the last change. */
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
         JOIN tips t ON t."tipsterId" = tp.id AND t."withdrawnAt" IS NULL
        WHERE tp.status = 'active'
        GROUP BY tp.id
       HAVING count(*) FILTER (WHERE t.status IN ('won', 'lost', 'void')) > 0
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
