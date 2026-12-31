import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Cron } from '@nestjs/schedule';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { Tip, TipStatus } from './entities/tip.entity';
import { CreateTipDto } from './dto/create-tip.dto';
import { UpdateTipDto } from './dto/update-tip.dto';
import { QueryTipsDto } from './dto/query-tips.dto';
import { User } from '../users/entities/user.entity';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { LeaguesService } from '../league/league.service';
import { UpdateTipStatusDto } from './dto/update-tip-status.dto';
import { GamificationService } from '../gamification/gamification.service';
import { canonicalPick } from './markets';
import { profitStats, type ProfitStats, type SettledTipRow } from './tip-stats';
import {
  TIP_MARKETS,
  isTipMarket,
  marketCaseSql,
  marketWhere,
  type TipMarket,
} from './market-hubs';
import { STRIKE_NOTE } from '../tipsters/tipsters.constants';

/** PATCH /tips/:id is for house tips; tipster tips change only through the logged tipster tools. */
export const TIPSTER_TIP_EDIT_REFUSED =
  'This is a tipster tip: use the tipster tools (Correct the odds, Hide reasoning, Void and add strike, or settle it on the settle page). Every change there is logged';

const VERSION_KEY = 'tips:version';
/** Explicit, long life for the generation key (never 0 = store default). */
const VERSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Unique per call in practice: milliseconds x 1000 + random 0-999 (stays below 2^53). */
const newGeneration = () =>
  Date.now() * 1000 + Math.floor(Math.random() * 1000);
const TIP_COLUMNS = [
  'tip.id',
  'tip.match',
  'tip.league',
  'tip.pick',
  'tip.category',
  'tip.odds',
  'tip.reasoning',
  'tip.kickoffTime',
  'tip.status',
  'tip.resultNotes',
  'tip.homeScore',
  'tip.awayScore',
  'tip.isVip',
  'tip.publishAt',
  'tip.tipsterId',
  // admins see a tipster tip's hidden reasoning, labelled as hidden
  'tip.reasoningHiddenAt',
  'tip.createdAt',
  'tip.updatedAt',
];

@Injectable()
export class TipsService {
  private readonly logger = new Logger(TipsService.name);

  constructor(
    @InjectRepository(Tip) private readonly tipRepository: Repository<Tip>,
    private readonly leaguesService: LeaguesService,
    private readonly gamification: GamificationService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  // --- access ------------------------------------------------------------------

  /** Admins and active VIPs may read premium tips. */
  private canSeeVip(user?: User | null): boolean {
    return !!user && (user.isAdmin() || user.hasActiveVip());
  }

  /** Only admins see scheduled (not yet published) tips. */
  private seesScheduled(user?: User | null): boolean {
    return !!user && user.isAdmin();
  }

  /** Cache tier: admin (sees scheduled) / VIP / free. */
  private tier(user?: User | null): 'a' | 'v' | 'f' {
    return this.seesScheduled(user) ? 'a' : this.canSeeVip(user) ? 'v' : 'f';
  }

  /** Public visibility rule for scheduled tips (query-time, so it is exact). */
  static readonly PUBLISHED_SQL =
    '(tip.publishAt IS NULL OR tip.publishAt <= now())';

  /**
   * House tips only (posted by admins). Tipster tips (tipsterId set) live on
   * /tipsters and must never appear in house lists, facets, teasers, the house
   * record, statistics or tip pages; admins can ask for them with ?source=.
   */
  static readonly HOUSE_SQL = 'tip.tipsterId IS NULL';

  /** Tip-cache version (bumped by every tip write, including settlement). */
  async cacheVersion(): Promise<number> {
    return this.version();
  }

  /** Bump the cache version (used by the admin fast-posting module too). */
  async invalidateCache(): Promise<void> {
    await this.invalidate();
  }

  private lastPublishCheck = new Date();

  /**
   * Scheduled tips become visible by the query-time rule above; this only
   * drops cached pages/counts promptly when one goes live (each instance has
   * its own in-memory cache, so no lock is needed).
   */
  @Cron('*/30 * * * * *')
  async releaseScheduled(): Promise<void> {
    const now = new Date();
    try {
      const [row] = await this.tipRepository.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM tips WHERE "publishAt" > $1 AND "publishAt" <= $2`,
        [this.lastPublishCheck, now],
      );
      if (row && row.n > 0) await this.invalidate();
      this.lastPublishCheck = now;
    } catch (error: unknown) {
      this.logger.warn(
        `Scheduled-tip release check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // --- cache -------------------------------------------------------------------

  /**
   * Current cache generation. Never a small counter: a ttl of 0 means "store default" (CACHE_TTL_SECONDS) with the
   * in-memory store, so a counter expired, fell back to 0 and old `tips:*:0:*` entries were served again after a
   * write. A missing key now starts a NEW generation (a timestamp), so stale keys can never be matched again.
   */
  private async version(): Promise<number> {
    const v = await this.cache.get<number>(VERSION_KEY);
    if (typeof v === 'number') return v;
    const fresh = newGeneration();
    await this.cache.set(VERSION_KEY, fresh, VERSION_TTL_MS);
    return fresh;
  }

  /** Explicit invalidation on every write: move to a new generation all feed keys embed. */
  private async invalidate(): Promise<void> {
    const prev = (await this.cache.get<number>(VERSION_KEY)) ?? 0;
    await this.cache.set(
      VERSION_KEY,
      Math.max(newGeneration(), prev + 1),
      VERSION_TTL_MS,
    );
  }

  // --- writes ------------------------------------------------------------------

  async create(createTipDto: CreateTipDto, user: User): Promise<Tip> {
    const { country, ...fields } = createTipDto;
    const kickoffTime = new Date(createTipDto.kickoffTime);
    if (kickoffTime <= new Date()) {
      throw new BadRequestException(
        'Kickoff is in the past: new tips need a future kickoff time',
      );
    }
    // One canonical pick model everywhere ("1" / "Home Win" -> "Home win").
    const canonical = canonicalPick(fields.pick, fields.category);
    const tip = this.tipRepository.create({
      ...fields,
      pick: canonical.pick,
      category: canonical.category,
      kickoffTime,
      createdBy: user,
    });
    const saved = await this.tipRepository.save(tip);
    await this.invalidate();
    void this.trackLeagueUsage(createTipDto.league, country || 'Unknown');
    void this.trackPickUsage(saved.pick, saved.category);
    return saved;
  }

  async update(id: string, dto: UpdateTipDto, user: User): Promise<Tip> {
    const tip = await this.tipRepository.findOne({
      where: { id },
      relations: ['createdBy'],
    });
    if (!tip) throw new NotFoundException(`Tip with ID "${id}" not found`);

    if (tip.createdBy?.id !== user.id && !user.isAdmin()) {
      throw new ForbiddenException(
        'You do not have permission to update this tip',
      );
    }

    // tipster tips: odds, pick, match and the rest change only through the logged tools
    if (tip.tipsterId) throw new BadRequestException(TIPSTER_TIP_EDIT_REFUSED);
    const { country, kickoffTime, ...rest } = dto;
    void country; // not a tips column
    const previousStatus = tip.status;
    assertTipsterSettle(tip, rest.status ?? tip.status, false);
    if (kickoffTime) {
      const next = new Date(kickoffTime);
      // Moving a kickoff INTO the past is refused; other fields of a tip that
      // has already started stay editable (kickoff omitted or unchanged).
      if (
        next.getTime() !== new Date(tip.kickoffTime).getTime() &&
        next <= new Date()
      ) {
        throw new BadRequestException('Kickoff is in the past');
      }
    }
    assertSettleAllowed(
      rest.status ?? tip.status,
      previousStatus,
      kickoffTime ? new Date(kickoffTime) : tip.kickoffTime,
    );
    Object.assign(tip, rest);
    if (rest.pick !== undefined || rest.category !== undefined) {
      const c = canonicalPick(tip.pick, tip.category);
      tip.pick = c.pick;
      tip.category = c.category;
    }
    if (kickoffTime) tip.kickoffTime = new Date(kickoffTime);

    const saved = await this.tipRepository.save(tip);
    await this.invalidate();
    if (saved.status !== previousStatus && saved.status !== TipStatus.PENDING) {
      await this.settle(saved.id);
    }
    return this.stripCreator(saved);
  }

  /**
   * Settle one tip. The row is locked for the check and the write, so two
   * settles at once run one after the other: the second sees the first's
   * result and gets 409 when it would change nothing.
   */
  async updateStatus(id: string, dto: UpdateTipStatusDto): Promise<Tip> {
    const saved = await this.tipRepository.manager.transaction(async (m) => {
      const repo = m.getRepository(Tip);
      const tip = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!tip) throw new NotFoundException(`Tip with ID ${id} not found`);
      assertTipsterSettle(tip, dto.status, dto.kickoffConfirmed === true);
      assertSettleAllowed(dto.status, tip.status, tip.kickoffTime);
      if (
        tip.status !== TipStatus.PENDING &&
        tip.status === dto.status &&
        (dto.resultNotes === undefined ||
          dto.resultNotes === tip.resultNotes) &&
        (dto.homeScore === undefined || dto.homeScore === tip.homeScore) &&
        (dto.awayScore === undefined || dto.awayScore === tip.awayScore)
      )
        throw new ConflictException(
          `This tip is already settled as ${tip.status}`,
        );

      tip.status = dto.status;
      if (dto.resultNotes !== undefined) tip.resultNotes = dto.resultNotes;
      if (dto.homeScore !== undefined) tip.homeScore = dto.homeScore;
      if (dto.awayScore !== undefined) tip.awayScore = dto.awayScore;
      return repo.save(tip);
    });
    await this.invalidate();
    if (saved.status !== TipStatus.PENDING) await this.settle(saved.id);
    return saved;
  }

  async delete(id: string, user: User): Promise<void> {
    const tip = await this.tipRepository.findOne({
      where: { id },
      relations: ['createdBy'],
    });
    if (!tip) throw new NotFoundException(`Tip with ID "${id}" not found`);
    if (tip.createdBy?.id !== user.id && !user.isAdmin()) {
      throw new ForbiddenException('You can only delete your own tips');
    }
    await this.tipRepository.remove(tip);
    await this.invalidate();
  }

  /** Never fails the admin action; the periodic sweep retries anything missed. */
  private async settle(tipId: string): Promise<void> {
    try {
      await this.gamification.settleTip(tipId);
    } catch (error: unknown) {
      this.logger.error(
        `Prediction settlement failed for tip ${tipId}; sweep will retry`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  // --- reads -------------------------------------------------------------------

  async findAll(
    query: QueryTipsDto,
    user?: User,
  ): Promise<PaginatedResponse<Tip>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    // SECURITY: the access tier is decided by the caller's entitlement, not
    // by the `isVip` query param. Previously `?isVip=true` was applied as a
    // plain filter, so anonymous users could list every premium tip.
    const entitled = this.canSeeVip(user);
    const effectiveVip = entitled ? query.isVip : false;

    // The result depends only on the TIER (entitled or not) and the filters,
    // never on which user asks, so every request can be served from cache.
    const cacheable = true;
    const key = `tips:feed:${await this.version()}:${this.tier(user)}:${JSON.stringify(
      [
        query.status,
        query.league,
        query.startDate,
        query.endDate,
        effectiveVip,
        query.view,
        normaliseSearch(query.search),
        searchInFor(query),
        query.market ?? null,
        sourceFor(query, this.seesScheduled(user)),
        needsResultFor(query, this.seesScheduled(user)),
        page,
        limit,
      ],
    )}`;
    if (cacheable) {
      const hit = await this.cache.get<PaginatedResponse<Tip>>(key);
      if (hit) return hit;
    }

    const qb = this.baseQuery();
    this.applyFilters(qb, query, entitled, {}, this.seesScheduled(user));

    // Count is cached separately from the page: it only depends on the
    // filters, so all pages of one filter set share it (it used to be
    // recomputed over ~all tips for every page).
    const countKey = `tips:count:${await this.version()}:${this.tier(user)}:${JSON.stringify(
      [
        query.status,
        query.league,
        query.startDate,
        query.endDate,
        effectiveVip,
        query.view,
        normaliseSearch(query.search),
        searchInFor(query),
        query.market ?? null,
        sourceFor(query, this.seesScheduled(user)),
        needsResultFor(query, this.seesScheduled(user)),
      ],
    )}`;
    let total = await this.cache.get<number>(countKey);
    if (total === undefined || total === null) {
      total = await qb.clone().getCount();
      await this.cache.set(countKey, total, 60_000);
    }

    // No join for house lists: LIMIT/OFFSET applies directly (one cheap query
    // for the page). Admin lists that include tipster tips join the profile
    // (many-to-one, so LIMIT/OFFSET stays safe) to show whose tip it is.
    if (sourceFor(query, this.seesScheduled(user)) !== 'house') {
      qb.leftJoin('tip.tipster', 'tp').addSelect([
        'tp.id',
        'tp.handle',
        'tp.displayName',
        'tp.status',
      ]);
    }
    const dir = feedOrder(query);
    const rows = await qb
      .orderBy('tip.kickoffTime', dir)
      .addOrderBy('tip.id', dir)
      .limit(limit)
      .offset((page - 1) * limit)
      .getMany();

    const result: PaginatedResponse<Tip> = {
      data: rows.map((t) => this.stripCreator(t)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
    if (cacheable) await this.cache.set(key, result, 30_000);
    return result;
  }

  /**
   * The filters shared by the feed and the facets. `omit` lets a facet ignore
   * its own dimension (league counts ignore the selected league; day counts
   * ignore the selected dates) so the picker always shows the alternatives.
   */
  private applyFilters(
    qb: SelectQueryBuilder<Tip>,
    query: QueryTipsDto,
    entitled: boolean,
    omit: { league?: boolean; dates?: boolean; market?: boolean } = {},
    showScheduled = false,
  ): void {
    if (!showScheduled) qb.andWhere(TipsService.PUBLISHED_SQL);
    // `showScheduled` is the admin flag: only admins may ask for tipster tips.
    const source = sourceFor(query, showScheduled);
    if (source === 'house') qb.andWhere(TipsService.HOUSE_SQL);
    else if (source === 'tipster') qb.andWhere('tip.tipsterId IS NOT NULL');
    // tips a tipster withdrew are gone from every list and the settle queue
    if (source !== 'house') qb.andWhere('tip.withdrawnAt IS NULL');
    if (needsResultFor(query, showScheduled)) {
      qb.andWhere('tip.status = :needsStatus AND tip.kickoffTime <= now()', {
        needsStatus: TipStatus.PENDING,
      });
    }
    const effectiveVip = entitled ? query.isVip : false;
    const statuses = statusesFor(query);
    if (statuses.length === 0) {
      qb.andWhere('1 = 0'); // status outside the chosen view: nothing matches
    } else if (statuses.length < 4) {
      qb.andWhere('tip.status IN (:...statuses)', { statuses });
    }
    if (query.league && !omit.league) {
      // Exact league name, case-insensitive (ILIKE without wildcards, served by
      // idx_tips_league_trgm). "Premier League" no longer matches "Ghana
      // Premier League"; free text belongs in `search`.
      qb.andWhere('tip.league ILIKE :league', {
        league: escapeLike(query.league.trim()),
      });
    }
    const search = normaliseSearch(query.search);
    if (search) {
      const escaped = escapeLike(search);
      // Served by idx_tips_match_trgm (and idx_tips_league_trgm for
      // teams_league) when the pg_trgm extension exists.
      if (searchInFor(query) === 'teams_league') {
        qb.andWhere('(tip.match ILIKE :search OR tip.league ILIKE :search)', {
          search: `%${escaped}%`,
        });
      } else {
        qb.andWhere('tip.match ILIKE :search', { search: `%${escaped}%` });
      }
    }
    if (query.market && !omit.market && isTipMarket(query.market)) {
      const m = marketWhere(query.market);
      qb.andWhere(m.sql, m.params);
    }
    if (!omit.dates) {
      if (query.startDate) {
        const start = new Date(query.startDate);
        start.setUTCHours(0, 0, 0, 0);
        qb.andWhere('tip.kickoffTime >= :start', { start });
      }
      if (query.endDate) {
        const end = new Date(query.endDate);
        end.setUTCHours(23, 59, 59, 999);
        qb.andWhere('tip.kickoffTime <= :end', { end });
      }
    }
    if (effectiveVip !== undefined) {
      qb.andWhere('tip.isVip = :vip', { vip: effectiveVip });
    } else if (!entitled) {
      qb.andWhere('tip.isVip = false');
    }
  }

  /**
   * Counts for the filter UI: leagues (with the same filters except league)
   * and tips per UTC day (= Ghana time) for today -7 .. today +7 (same filters
   * except dates). Counts only, and only of tips the caller could list
   * (non-entitled callers count free tips only), so nothing about VIP picks
   * is revealed. Cached 60 s per tier + filters; tip writes invalidate.
   */
  async getFacets(query: QueryTipsDto, user?: User): Promise<TipFacets> {
    const entitled = this.canSeeVip(user);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const todayKey = today.toISOString().slice(0, 10);
    const key = `tips:facets:${await this.version()}:${this.tier(user)}:${todayKey}:${JSON.stringify(
      [
        query.status,
        query.league,
        query.startDate,
        query.endDate,
        entitled ? query.isVip : false,
        query.view,
        normaliseSearch(query.search),
        searchInFor(query),
        query.market ?? null,
        sourceFor(query, this.seesScheduled(user)),
        needsResultFor(query, this.seesScheduled(user)),
      ],
    )}`;
    const hit = await this.cache.get<TipFacets>(key);
    if (hit) return hit;

    const leaguesQb = this.tipRepository.createQueryBuilder('tip');
    this.applyFilters(
      leaguesQb,
      query,
      entitled,
      { league: true },
      this.seesScheduled(user),
    );
    const leagueRows = await leaguesQb
      // Grouped case-insensitively, exactly like the (exact, case-insensitive)
      // league filter, so a picker count always equals the list it opens.
      // Display the most common spelling of the name.
      .select('mode() WITHIN GROUP (ORDER BY tip.league)', 'league')
      .addSelect('COUNT(*)::int', 'count')
      // Tips store the league NAME only; take the country from the leagues
      // table when the name is unambiguous (e.g. "Premier League" is not).
      .addSelect(
        `(SELECT CASE WHEN count(*) = 1 THEN min(l.country) END FROM leagues l WHERE lower(l.name) = lower(min(tip.league)))`,
        'country',
      )
      .groupBy('lower(tip.league)')
      .orderBy('count', 'DESC')
      .addOrderBy('league', 'ASC')
      .getRawMany<{ league: string; count: number; country: string | null }>();

    const from = new Date(today.getTime() - 7 * DAY_MS);
    const to = new Date(today.getTime() + 8 * DAY_MS); // exclusive: end of day +7
    const daysQb = this.tipRepository.createQueryBuilder('tip');
    this.applyFilters(
      daysQb,
      query,
      entitled,
      { dates: true },
      this.seesScheduled(user),
    );
    const dayRows = await daysQb
      .select(`to_char(timezone('UTC', tip.kickoffTime), 'YYYY-MM-DD')`, 'date')
      .addSelect('COUNT(*)::int', 'count')
      .andWhere(
        'tip.kickoffTime >= :facetFrom AND tip.kickoffTime < :facetTo',
        {
          facetFrom: from,
          facetTo: to,
        },
      )
      .groupBy('date')
      .getRawMany<{ date: string; count: number }>();
    const byDay = new Map(dayRows.map((r) => [r.date, Number(r.count)]));
    const days: Array<{ date: string; count: number }> = [];
    for (let i = -7; i <= 7; i++) {
      const d = new Date(today.getTime() + i * DAY_MS)
        .toISOString()
        .slice(0, 10);
      days.push({ date: d, count: byDay.get(d) ?? 0 });
    }

    // Market hubs: same filters except the market itself, grouped by the
    // canonical category + pick (tips/market-hubs.ts). Every hub is listed,
    // 0 when it has no tips, in the fixed hub order.
    const marketsQb = this.tipRepository.createQueryBuilder('tip');
    this.applyFilters(
      marketsQb,
      query,
      entitled,
      { market: true },
      this.seesScheduled(user),
    );
    const marketRows = await marketsQb
      .select(marketCaseSql(), 'market')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('market')
      .getRawMany<{ market: string | null; count: number }>();
    const byMarket = new Map(
      (marketRows ?? [])
        .filter((r) => isTipMarket(r?.market))
        .map((r) => [r.market as string, Number(r.count)]),
    );
    const markets = TIP_MARKETS.map((m) => ({
      market: m,
      count: byMarket.get(m) ?? 0,
    }));

    const leagues = leagueRows.map((r) => ({
      league: r.league,
      country: r.country ?? null,
      count: Number(r.count),
    }));
    const result: TipFacets = {
      timezone: 'UTC',
      total: leagues.reduce((n, l) => n + l.count, 0),
      leagues,
      days,
      markets,
    };
    await this.cache.set(key, result, 60_000);
    return result;
  }

  /**
   * Locked VIP teasers for public pages (e.g. "VIP tips today"): published,
   * pending VIP tips in a UTC day range, soonest first. ONLY match, league,
   * kickoff and status are returned: never the pick, market, odds or reasoning,
   * so the teaser cannot leak what members pay for. Same for every caller
   * (cached 60 s per filter set; tip writes invalidate).
   */
  async getTeasers(query: {
    startDate?: string;
    endDate?: string;
    league?: string;
    limit?: number;
  }): Promise<{ data: TipTeaser[] }> {
    const limit = Math.min(Math.max(query.limit ?? 10, 1), 30);
    const start = new Date(query.startDate ?? new Date().toISOString());
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(query.endDate ?? start.toISOString());
    end.setUTCHours(23, 59, 59, 999);
    const league = query.league?.trim() || null;
    const key = `tips:teasers:${await this.version()}:${JSON.stringify([
      start.toISOString(),
      end.toISOString(),
      league?.toLowerCase() ?? null,
      limit,
    ])}`;
    const hit = await this.cache.get<{ data: TipTeaser[] }>(key);
    if (hit) return hit;

    const qb = this.tipRepository
      .createQueryBuilder('tip')
      .select([
        'tip.id',
        'tip.match',
        'tip.league',
        'tip.kickoffTime',
        'tip.status',
      ])
      .where('tip.isVip = true')
      .andWhere(TipsService.HOUSE_SQL)
      .andWhere('tip.status = :pending', { pending: TipStatus.PENDING })
      .andWhere(TipsService.PUBLISHED_SQL)
      .andWhere('tip.kickoffTime >= :start AND tip.kickoffTime <= :end', {
        start,
        end,
      });
    if (league) {
      qb.andWhere('tip.league ILIKE :league', { league: escapeLike(league) });
    }
    const rows = await qb
      .orderBy('tip.kickoffTime', 'ASC')
      .addOrderBy('tip.id', 'ASC')
      .limit(limit)
      .getMany();
    const result = {
      data: rows.map((t) => ({
        id: t.id,
        match: t.match,
        league: t.league,
        kickoffTime: t.kickoffTime,
        status: t.status,
      })),
    };
    await this.cache.set(key, result, 60_000);
    return result;
  }

  /**
   * Track record in ONE request (replaces three status-filtered feed calls):
   * settled counts plus the most recent settled tips. VIP tips are included
   * only for entitled callers asking for access=all. Cached 60 s; any tip
   * write (incl. settlement) bumps the version and invalidates it.
   */
  async getRecord(
    access: 'free' | 'all' = 'free',
    limit = 10,
    user?: User,
  ): Promise<TipRecord> {
    const effective: 'free' | 'all' =
      access === 'all' && this.canSeeVip(user) ? 'all' : 'free';
    const key = `tips:record:${await this.version()}:${effective}:${limit}`;
    const hit = await this.cache.get<TipRecord>(key);
    if (hit) return hit;

    const scope = (qb: SelectQueryBuilder<Tip>) => {
      qb.where('tip.status IN (:...settled)', { settled: SETTLED });
      qb.andWhere(TipsService.PUBLISHED_SQL);
      qb.andWhere(TipsService.HOUSE_SQL);
      if (effective === 'free') qb.andWhere('tip.isVip = false');
      return qb;
    };
    const [counts, recent] = await Promise.all([
      scope(this.tipRepository.createQueryBuilder('tip'))
        .select('tip.status', 'status')
        .addSelect('COUNT(*)::int', 'count')
        .groupBy('tip.status')
        .getRawMany<{ status: TipStatus; count: number }>(),
      scope(this.tipRepository.createQueryBuilder('tip'))
        .select(['tip.id', 'tip.status', 'tip.kickoffTime', 'tip.match'])
        .orderBy('tip.kickoffTime', 'DESC')
        .addOrderBy('tip.id', 'DESC')
        .limit(limit)
        .getMany(),
    ]);
    const n = (st: TipStatus) =>
      Number(counts.find((c) => c.status === st)?.count ?? 0);
    const result: TipRecord = {
      access: effective,
      won: n(TipStatus.WON),
      lost: n(TipStatus.LOST),
      void: n(TipStatus.VOID),
      total: n(TipStatus.WON) + n(TipStatus.LOST) + n(TipStatus.VOID),
      recent: recent.map((t) => ({
        id: t.id,
        status: t.status,
        kickoffTime: t.kickoffTime,
        match: t.match,
      })),
    };
    await this.cache.set(key, result, 60_000);
    return result;
  }

  async findById(id: string, user?: User): Promise<Tip> {
    const key = `tips:one:${await this.version()}:${id}`;
    let tip = await this.cache.get<Tip>(key);
    if (!tip) {
      const found = await this.baseQuery()
        .andWhere('tip.id = :id', { id })
        .getOne();
      if (!found) throw new NotFoundException(`Tip with ID "${id}" not found`);
      tip = found;
      await this.cache.set(key, tip, 30_000);
    }

    // Tipster tips have no house tip page: only admins can read them by id.
    if (tip.tipsterId && !this.seesScheduled(user)) {
      throw new NotFoundException(`Tip with ID "${id}" not found`);
    }

    // Scheduled tips do not exist for non-admins until they are published.
    if (
      tip.publishAt &&
      new Date(tip.publishAt) > new Date() &&
      !this.seesScheduled(user)
    ) {
      throw new NotFoundException(`Tip with ID "${id}" not found`);
    }

    // SECURITY: premium tip details were readable by id with no auth at all.
    // The 403 carries a public teaser (teams, league, kickoff, status; never the
    // pick, odds or reasoning) so the locked page can have a neutral, dated title.
    if (tip.isVip && !this.canSeeVip(user)) {
      throw new ForbiddenException({
        message: 'VIP subscription required to view this tip',
        error: 'Forbidden',
        teaser: {
          id: tip.id,
          match: tip.match,
          league: tip.league,
          kickoffTime: tip.kickoffTime,
          status: tip.status,
        },
      });
    }
    // a copy: the cached object must keep its internal fields (tipsterId)
    return this.stripCreator({ ...tip } as Tip);
  }

  /**
   * Public statistics: counts and win rate (unchanged shape) plus `profit`,
   * flat 1-unit stake profit, ROI, average odds and form, overall, split by
   * free and VIP, and month by month (see tip-stats.ts). Published house tips
   * only; VIP tips appear as totals only, never their picks. Cached under the
   * tips version key, so any tip write (incl. settlement) refreshes it.
   */
  async getStatistics(): Promise<TipStatistics> {
    const key = `tips:stats:${await this.version()}`;
    const hit = await this.cache.get<TipStatistics>(key);
    if (hit) return hit;

    // One grouped query instead of five separate COUNTs.
    const [rows, settledRows] = await Promise.all([
      this.tipRepository
        .createQueryBuilder('tip')
        .select('tip.status', 'status')
        .addSelect('COUNT(*)::int', 'count')
        .where(TipsService.PUBLISHED_SQL)
        .andWhere(TipsService.HOUSE_SQL)
        .groupBy('tip.status')
        .getRawMany<{ status: TipStatus; count: number }>(),
      // house tips only: tipster tips have their own record on their profile
      this.tipRepository
        .createQueryBuilder('tip')
        .select('tip.status', 'status')
        .addSelect('tip.odds', 'odds')
        .addSelect('tip.isVip', 'isVip')
        .addSelect('tip.kickoffTime', 'kickoffTime')
        .where('tip.status IN (:...settled)', { settled: SETTLED })
        .andWhere(TipsService.PUBLISHED_SQL)
        .andWhere(TipsService.HOUSE_SQL)
        .getRawMany<SettledTipRow>(),
    ]);

    const by = (s: TipStatus) => rows.find((r) => r.status === s)?.count ?? 0;
    const won = by(TipStatus.WON);
    const lost = by(TipStatus.LOST);
    const settled = won + lost;
    const result: TipStatistics = {
      total: rows.reduce((a, r) => a + r.count, 0),
      won,
      lost,
      pending: by(TipStatus.PENDING),
      voided: by(TipStatus.VOID),
      settled,
      winRate: settled > 0 ? Number(((won / settled) * 100).toFixed(2)) : 0,
      profit: profitStats(settledRows),
    };
    await this.cache.set(key, result, 300_000);
    return result;
  }

  async getVipTips(user: User, query: QueryTipsDto) {
    if (!this.canSeeVip(user)) {
      throw new ForbiddenException(
        'VIP subscription required to access VIP tips',
      );
    }
    return this.findAll({ ...query, isVip: true }, user);
  }

  // --- helpers -----------------------------------------------------------------

  private baseQuery(): SelectQueryBuilder<Tip> {
    return this.tipRepository
      .createQueryBuilder('tip')
      .select([...TIP_COLUMNS, 'tip.createdById'])
      .where('1 = 1');
  }

  /** Public responses expose the creator's id only, never contact details. */
  private stripCreator(tip: Tip): Tip {
    if (tip.createdBy) {
      tip.createdBy = { id: tip.createdBy.id } as User;
    } else if (tip.createdById) {
      tip.createdBy = { id: tip.createdById } as User;
    }
    delete (tip as Partial<Tip>).createdById; // internal; response shape is unchanged
    delete (tip as Partial<Tip>).tipsterId; // internal; admins get `tipster` when joined
    if (!tip.tipster) delete (tip as Partial<Tip>).tipster;
    // only set on tipster tips (admin views); house responses keep their shape
    if (!tip.reasoningHiddenAt) delete (tip as Partial<Tip>).reasoningHiddenAt;
    return tip;
  }

  private async trackPickUsage(pick: string, category: string): Promise<void> {
    try {
      await this.tipRepository.query(
        `INSERT INTO picks (name, category, "usageCount") VALUES ($1, $2, 1)
         ON CONFLICT (name, category) DO UPDATE SET "usageCount" = picks."usageCount" + 1`,
        [pick, category],
      );
    } catch (error) {
      this.logger.error('Failed to track pick usage', String(error));
    }
  }

  private async trackLeagueUsage(
    league: string,
    country: string,
  ): Promise<void> {
    try {
      await this.leaguesService.incrementUsage(league, country);
    } catch (error) {
      this.logger.error('Failed to track league usage', String(error));
    }
  }
}

const DAY_MS = 86_400_000;
const SETTLED: TipStatus[] = [TipStatus.WON, TipStatus.LOST, TipStatus.VOID];

export interface TipStatistics {
  total: number;
  won: number;
  lost: number;
  pending: number;
  voided: number;
  /** won + lost */
  settled: number;
  winRate: number;
  /** Flat 1-unit stake profit, overall / free / VIP / by month (tip-stats.ts). */
  profit: ProfitStats;
}

export interface TipRecord {
  access: 'free' | 'all';
  won: number;
  lost: number;
  void: number;
  total: number;
  recent: Array<{
    id: string;
    status: TipStatus;
    kickoffTime: Date;
    match: string;
  }>;
}

/** A locked VIP tip as shown to everyone: no pick, market, odds or reasoning. */
export interface TipTeaser {
  id: string;
  match: string;
  league: string;
  kickoffTime: Date;
  status: TipStatus;
}

export interface TipFacets {
  timezone: 'UTC';
  /** Tips matching the filters except league (sum of league counts). */
  total: number;
  leagues: Array<{ league: string; country: string | null; count: number }>;
  /** today-7 .. today+7, every day present (count 0 when none). */
  days: Array<{ date: string; count: number }>;
  /** Market hubs (tips/market-hubs.ts) with counts; ignores the selected market. */
  markets: Array<{ market: TipMarket; count: number }>;
}

/** Escape LIKE wildcards so user input is matched literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function normaliseSearch(search: string | undefined): string | undefined {
  const s = search?.trim();
  return s && s.length >= 2 ? s.toLowerCase() : undefined;
}

/** Which fields `search` matches; anything but `teams_league` is the team search. */
function searchInFor(query: QueryTipsDto): 'teams' | 'teams_league' {
  return query.searchIn === 'teams_league' ? 'teams_league' : 'teams';
}

/** Statuses a query may match: the view's set narrowed by an explicit status. */
function statusesFor(query: QueryTipsDto): TipStatus[] {
  const all = Object.values(TipStatus);
  const byView =
    query.view === 'upcoming'
      ? [TipStatus.PENDING]
      : query.view === 'results'
        ? SETTLED
        : all;
  return query.status ? byView.filter((s) => s === query.status) : byView;
}

/** Which tips a list covers: house for everyone; admins may ask for tipster or all. */
function sourceFor(
  query: QueryTipsDto,
  admin: boolean,
): 'house' | 'tipster' | 'all' {
  return admin && query.source ? query.source : 'house';
}

/** Admin queue filter: pending tips whose kickoff has passed. */
function needsResultFor(query: QueryTipsDto, admin: boolean): boolean {
  return admin && query.needsResult === true;
}

/** Results read newest first; everything else soonest first. */
function feedOrder(query: QueryTipsDto): 'ASC' | 'DESC' {
  if (query.view === 'results') return 'DESC';
  if (!query.view && query.status && SETTLED.includes(query.status)) {
    return 'DESC';
  }
  return 'ASC';
}

/**
 * Tipster tips: a withdrawn tip is never settled, a tip voided with a strike
 * is final, and won/lost need the admin to confirm the real kickoff was after
 * the tip was posted (the settle page asks; "posted after the match started"
 * goes through the strike path).
 */
export function assertTipsterSettle(
  tip: Pick<Tip, 'tipsterId' | 'withdrawnAt' | 'status'> &
    Partial<Pick<Tip, 'resultNotes'>>,
  next: TipStatus,
  kickoffConfirmed: boolean,
): void {
  if (!tip.tipsterId) return;
  if (tip.withdrawnAt)
    throw new BadRequestException('The tipster withdrew this tip');
  if (tip.resultNotes?.startsWith(STRIKE_NOTE))
    throw new ConflictException(
      'This tip was voided with a strike: that is final and it cannot be settled again',
    );
  if (
    next !== tip.status &&
    (next === TipStatus.WON || next === TipStatus.LOST) &&
    !kickoffConfirmed
  ) {
    throw new BadRequestException(
      'Confirm the real kickoff was after the tip was posted before settling a tipster tip',
    );
  }
}

/**
 * Won/lost need the match to have been played: before kickoff only "void"
 * (e.g. postponed) is accepted. Re-saving an unchanged status is not a change.
 */
export function assertSettleAllowed(
  next: TipStatus,
  previous: TipStatus,
  kickoff: Date,
): void {
  if (
    next !== previous &&
    (next === TipStatus.WON || next === TipStatus.LOST) &&
    new Date(kickoff) > new Date()
  ) {
    throw new BadRequestException(
      'The match has not kicked off yet: only "void" can be set before kickoff',
    );
  }
}
