import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cron } from '@nestjs/schedule';
import type { Cache } from 'cache-manager';
import { createHash } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { withAdvisoryLock } from '../common/advisory-lock';
import { AppConfigService } from '../config/app-config.service';
import { Partner } from './entities/partner.entity';
import { PromoClick } from './entities/promo-click.entity';
import { PromoDailyStat } from './entities/promo-daily-stat.entity';
import { PromoSettings } from './entities/promo-settings.entity';
import {
  DEFAULT_VIP_HIDE,
  isClickPlacement,
  isPlacement,
  LOGO_MAX_BYTES,
  Placement,
  PLACEMENTS,
  PROMO_CACHE_PREFIX,
  PROMO_CACHE_TTL_MS,
} from './promotions.constants';
import {
  allowedInCountry,
  arrangeForPlacement,
  filterEligible,
  inDateWindow,
  logoUrlFor,
  PartnerSnapshot,
  PublicPromoList,
  toPublicPromo,
  utcDay,
  visitorHash,
} from './promo-selection';
import { checkLogo, normaliseAffiliateUrl, slugify } from './promo-validation';
import type {
  CreatePartnerDto,
  UpdatePartnerDto,
  UpdatePromoSettingsDto,
} from './promotions.dto';

export interface PromoSettingsView {
  listRowEnabled: boolean;
  vipHidePlacements: Placement[];
}

export interface AdminPartnerView {
  id: string;
  name: string;
  slug: string;
  affiliateUrl: string;
  promoCode: string | null;
  bonusHeadline: string | null;
  bonusTerms: string | null;
  paymentMethods: string[];
  countries: string[];
  placements: Placement[];
  weight: number;
  active: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
  sortOrder: number;
  logoUrl: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
  logoMime: string | null;
  logoBytes: number | null;
  liveNow: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface UploadedLogo {
  buffer: Buffer;
  size: number;
}

export interface ClickContext {
  placement: unknown;
  tipId: unknown;
  ip: string;
  country: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SETTINGS_KEY = `${PROMO_CACHE_PREFIX}settings`;
const placementKey = (p: Placement) => `${PROMO_CACHE_PREFIX}placement:${p}`;
/** Click rows are kept for this long; daily stats are kept indefinitely. */
const CLICK_RETENTION_DAYS = 180;
const MAX_STATS_RANGE_DAYS = 366;
/** Advisory-lock key for the click-pruning cron (see common/advisory-lock.ts). */
export const LOCK_PROMO_PRUNE = 72173341;

@Injectable()
export class PromotionsService {
  private readonly logger = new Logger(PromotionsService.name);

  constructor(
    @InjectRepository(Partner) private readonly partners: Repository<Partner>,
    @InjectRepository(PromoClick)
    private readonly clicks: Repository<PromoClick>,
    @InjectRepository(PromoDailyStat)
    private readonly stats: Repository<PromoDailyStat>,
    @InjectRepository(PromoSettings)
    private readonly settingsRepo: Repository<PromoSettings>,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    private readonly config: AppConfigService,
    private readonly dataSource: DataSource,
  ) {}

  // ===========================================================================
  // Public
  // ===========================================================================

  /**
   * Partners for one placement. The DB read (active + placement) is cached
   * for 60 s per placement; the date window, country and VIP rules are
   * applied per request on top of the cached snapshot, so an offer stops
   * showing the moment its end date passes.
   */
  async listForPlacement(
    placement: Placement,
    opts: {
      country: string | null;
      vip: boolean;
      tipId?: string | null;
      now?: Date;
      rand?: () => number;
    },
  ): Promise<PublicPromoList> {
    const empty: PublicPromoList = { placement, items: [] };
    const settings = await this.getSettings();
    if (placement === 'list_row' && !settings.listRowEnabled) return empty;
    if (opts.vip && settings.vipHidePlacements.includes(placement)) {
      return empty;
    }

    const snapshot = await this.placementSnapshot(placement);
    const eligible = filterEligible(
      snapshot,
      opts.country,
      opts.now ?? new Date(),
    );
    const chosen = arrangeForPlacement(placement, eligible, opts.rand);
    return {
      placement,
      items: chosen.map((p) => toPublicPromo(p, placement, opts.tipId)),
    };
  }

  private async placementSnapshot(
    placement: Placement,
  ): Promise<PartnerSnapshot[]> {
    const key = placementKey(placement);
    const hit = await this.safeCacheGet<PartnerSnapshot[]>(key);
    if (hit) return hit;
    const rows = await this.partners
      .createQueryBuilder('p')
      .where('p.active = true')
      .andWhere(':placement = ANY(p.placements)', { placement })
      .orderBy('p.sortOrder', 'ASC')
      .addOrderBy('p.name', 'ASC')
      .getMany();
    const snap = rows.map((p) => this.toSnapshot(p));
    await this.safeCacheSet(key, snap);
    return snap;
  }

  private toSnapshot(p: Partner): PartnerSnapshot {
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      logoHash: p.logoHash,
      logoWidth: p.logoWidth,
      logoHeight: p.logoHeight,
      promoCode: p.promoCode,
      bonusHeadline: p.bonusHeadline,
      bonusTerms: p.bonusTerms,
      paymentMethods: p.paymentMethods ?? [],
      countries: p.countries ?? [],
      weight: p.weight,
      sortOrder: p.sortOrder,
      startsAt: p.startsAt ? new Date(p.startsAt).toISOString() : null,
      endsAt: p.endsAt ? new Date(p.endsAt).toISOString() : null,
    };
  }

  /**
   * Affiliate redirect. Returns the URL to 302 to, or null (unknown / off /
   * out of date). The target is ONLY ever the partner's stored, validated
   * https URL; nothing from the request can influence it. It is re-validated
   * here as defence in depth against a bad row written outside the API.
   */
  async resolveClick(
    slug: string,
    ctx: ClickContext,
    now: Date = new Date(),
  ): Promise<string | null> {
    if (typeof slug !== 'string' || !/^[a-z0-9-]{1,40}$/.test(slug)) {
      return null;
    }
    const partner = await this.partners.findOne({
      where: { slug, active: true },
    });
    if (!partner || !inDateWindow(partner, now)) return null;
    // Licensing: a partner restricted to some countries is never linked for
    // a visitor outside them, or whose country is unknown.
    if (!allowedInCountry(partner.countries ?? [], ctx.country)) return null;
    const target = normaliseAffiliateUrl(partner.affiliateUrl);
    if (!target) {
      this.logger.warn(`Partner ${partner.id} has an invalid affiliate URL`);
      return null;
    }

    const placement = isClickPlacement(ctx.placement)
      ? ctx.placement
      : 'unknown';
    const tipId =
      typeof ctx.tipId === 'string' && UUID_RE.test(ctx.tipId)
        ? ctx.tipId
        : null;
    try {
      const vh = visitorHash(ctx.ip, this.config.jwtSecret, now);
      // The visitor hash already changes every UTC day, so "first click of
      // this visitor on this partner" = first row for (partnerId, visitorHash).
      // The partial unique index makes the claim atomic under concurrency.
      const first: unknown = await this.clicks.query(
        `INSERT INTO promo_clicks ("partnerId", placement, "tipId", country, "visitorHash", "firstOfDay")
         VALUES ($1, $2, $3, $4, $5, true)
         ON CONFLICT ("partnerId", "visitorHash") WHERE "firstOfDay" DO NOTHING
         RETURNING id`,
        [partner.id, placement, tipId, ctx.country, vh],
      );
      const isFirst = Array.isArray(first) && first.length > 0;
      if (!isFirst) {
        await this.clicks.insert({
          partnerId: partner.id,
          placement,
          tipId,
          country: ctx.country,
          visitorHash: vh,
          firstOfDay: false,
        });
      }
      await this.bumpDaily(
        partner.id,
        placement,
        utcDay(now),
        0,
        1,
        isFirst ? 1 : 0,
      );
    } catch (err) {
      // Never block the visitor's redirect on a logging failure.
      this.logger.warn(`Click not recorded: ${(err as Error).message}`);
    }
    return target;
  }

  /** Upsert one daily counter row (views / clicks / unique clicks are added). */
  private async bumpDaily(
    partnerId: string,
    placement: string,
    day: string,
    views: number,
    clicks: number,
    uniqueClicks: number,
  ): Promise<void> {
    await this.stats.query(
      `INSERT INTO promo_daily_stats ("partnerId", placement, day, views, clicks, "uniqueClicks")
       VALUES ($1, $2, $3::date, $4, $5, $6)
       ON CONFLICT ("partnerId", placement, day) DO UPDATE
       SET views = promo_daily_stats.views + EXCLUDED.views,
           clicks = promo_daily_stats.clicks + EXCLUDED.clicks,
           "uniqueClicks" = promo_daily_stats."uniqueClicks" + EXCLUDED."uniqueClicks"`,
      [partnerId, placement, day, views, clicks, uniqueClicks],
    );
  }

  /**
   * Batched view counting. Duplicates within a batch count once. The join
   * drops unknown partners AND placements the partner is not assigned to, so
   * a client can neither create rows nor inflate a placement it never saw.
   */
  async recordViews(
    items: Array<{ partnerId: string; placement: string }>,
    now: Date = new Date(),
  ): Promise<number> {
    const seen = new Set<string>();
    const ids: string[] = [];
    const placements: string[] = [];
    for (const it of items) {
      if (!isPlacement(it.placement) || !UUID_RE.test(it.partnerId)) continue;
      const k = `${it.partnerId.toLowerCase()}|${it.placement}`;
      if (seen.has(k)) continue;
      seen.add(k);
      ids.push(it.partnerId.toLowerCase());
      placements.push(it.placement);
    }
    if (ids.length === 0) return 0;
    await this.stats.query(
      `INSERT INTO promo_daily_stats ("partnerId", placement, day, views, clicks, "uniqueClicks")
       SELECT p.id, v.placement, $1::date, 1, 0, 0
       FROM unnest($2::uuid[], $3::text[]) AS v(pid, placement)
       JOIN promo_partners p ON p.id = v.pid AND v.placement = ANY(p.placements)
       ON CONFLICT ("partnerId", placement, day) DO UPDATE
       SET views = promo_daily_stats.views + EXCLUDED.views`,
      [utcDay(now), ids, placements],
    );
    return ids.length;
  }

  /** Logo bytes, only when `hash` is the partner's current logo hash. */
  async getLogo(
    id: string,
    hash: string,
  ): Promise<{ bytes: Buffer; mime: string } | null> {
    if (!UUID_RE.test(id) || !/^[0-9a-f]{16}$/.test(hash)) return null;
    const row = await this.partners
      .createQueryBuilder('p')
      .addSelect('p.logo')
      .where('p.id = :id', { id })
      .getOne();
    if (!row || !row.logo || !row.logoMime || row.logoHash !== hash) {
      return null;
    }
    return { bytes: row.logo, mime: row.logoMime };
  }

  // ===========================================================================
  // Settings
  // ===========================================================================

  async getSettings(): Promise<PromoSettingsView> {
    const hit = await this.safeCacheGet<PromoSettingsView>(SETTINGS_KEY);
    if (hit) return hit;
    const row = await this.settingsRepo.findOne({ where: { id: 1 } });
    const view: PromoSettingsView = {
      listRowEnabled: row?.listRowEnabled ?? false,
      vipHidePlacements: (row?.vipHidePlacements ?? DEFAULT_VIP_HIDE).filter(
        isPlacement,
      ),
    };
    await this.safeCacheSet(SETTINGS_KEY, view);
    return view;
  }

  async updateSettings(
    dto: UpdatePromoSettingsDto,
  ): Promise<PromoSettingsView> {
    const patch: Partial<PromoSettings> = { id: 1 };
    if (typeof dto.listRowEnabled === 'boolean') {
      patch.listRowEnabled = dto.listRowEnabled;
    }
    if (Array.isArray(dto.vipHidePlacements)) {
      patch.vipHidePlacements = dto.vipHidePlacements.filter(isPlacement);
    }
    await this.settingsRepo.save(patch);
    await this.invalidate();
    return this.getSettings();
  }

  // ===========================================================================
  // Admin CRUD
  // ===========================================================================

  async adminList(): Promise<{ items: AdminPartnerView[] }> {
    const rows = await this.partners.find({
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
    const now = new Date();
    return { items: rows.map((p) => this.toAdmin(p, now)) };
  }

  async create(dto: CreatePartnerDto): Promise<AdminPartnerView> {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) {
      throw new BadRequestException(
        'Could not derive a slug from the name; send one',
      );
    }
    const affiliateUrl = this.requireUrl(dto.affiliateUrl);
    const startsAt = this.toDate(dto.startsAt);
    const endsAt = this.toDate(dto.endsAt);
    this.checkWindow(startsAt, endsAt);
    await this.assertSlugFree(slug);

    const max = await this.partners
      .createQueryBuilder('p')
      .select('COALESCE(MAX(p.sortOrder), -1)', 'max')
      .getRawOne<{ max: number | string }>();

    const entity = this.partners.create({
      name: dto.name,
      slug,
      affiliateUrl,
      promoCode: dto.promoCode ?? null,
      bonusHeadline: dto.bonusHeadline ?? null,
      bonusTerms: dto.bonusTerms ?? null,
      paymentMethods: dto.paymentMethods ?? [],
      countries: dto.countries ?? [],
      placements: dto.placements ?? [],
      weight: dto.weight ?? 10,
      active: dto.active ?? true,
      startsAt,
      endsAt,
      sortOrder: Number(max?.max ?? -1) + 1,
    });
    const saved = await this.saveUnique(entity);
    await this.invalidate();
    return this.toAdmin(saved, new Date());
  }

  async update(id: string, dto: UpdatePartnerDto): Promise<AdminPartnerView> {
    const p = await this.mustFind(id);
    if (dto.name != null) p.name = dto.name;
    if (dto.slug != null && dto.slug !== p.slug) {
      await this.assertSlugFree(dto.slug, p.id);
      p.slug = dto.slug;
    }
    if (dto.affiliateUrl != null)
      p.affiliateUrl = this.requireUrl(dto.affiliateUrl);
    if (dto.promoCode !== undefined) p.promoCode = dto.promoCode ?? null;
    if (dto.bonusHeadline !== undefined) {
      p.bonusHeadline = dto.bonusHeadline ?? null;
    }
    if (dto.bonusTerms !== undefined) p.bonusTerms = dto.bonusTerms ?? null;
    if (dto.paymentMethods != null) p.paymentMethods = dto.paymentMethods;
    if (dto.countries != null) p.countries = dto.countries;
    if (dto.placements != null) p.placements = dto.placements;
    if (dto.weight != null) p.weight = dto.weight;
    if (dto.active != null) p.active = dto.active;
    if (dto.startsAt !== undefined) p.startsAt = this.toDate(dto.startsAt);
    if (dto.endsAt !== undefined) p.endsAt = this.toDate(dto.endsAt);
    this.checkWindow(p.startsAt, p.endsAt);
    const saved = await this.saveUnique(p);
    await this.invalidate();
    return this.toAdmin(saved, new Date());
  }

  async remove(id: string): Promise<void> {
    let res: { affected?: number | null };
    try {
      res = await this.partners.delete({ id });
    } catch (err) {
      // reward_claims keep their partner (FK RESTRICT): the review history
      // must not disappear with the partner.
      if ((err as { code?: string }).code === '23503') {
        throw new ConflictException(
          'This partner has sign-up reward claims. Switch it off instead of deleting it.',
        );
      }
      throw err;
    }
    if (!res.affected) throw new NotFoundException('Partner not found');
    await this.invalidate();
  }

  async setLogo(
    id: string,
    file: UploadedLogo | undefined,
  ): Promise<AdminPartnerView> {
    if (!file || !Buffer.isBuffer(file.buffer)) {
      throw new BadRequestException('Send the image in the "logo" field');
    }
    const check = checkLogo(file.buffer);
    if (!check.ok) {
      if (check.reason === 'too_large') {
        throw new PayloadTooLargeException(
          `Logo must be at most ${LOGO_MAX_BYTES / 1024} KB`,
        );
      }
      throw new BadRequestException(
        check.reason === 'bad_size'
          ? 'Logo must be between 16 and 2000 pixels wide and high'
          : check.reason === 'empty'
            ? 'The logo file is empty'
            : 'Logo must be a PNG, JPEG or WebP image',
      );
    }
    const p = await this.mustFind(id);
    const hash = createHash('sha256')
      .update(file.buffer)
      .digest('hex')
      .slice(0, 16);
    await this.partners.update(
      { id: p.id },
      {
        logo: file.buffer,
        logoHash: hash,
        logoMime: check.image.mime,
        logoWidth: check.image.width,
        logoHeight: check.image.height,
        logoBytes: file.buffer.length,
      },
    );
    await this.invalidate();
    return this.toAdmin(await this.mustFind(id), new Date());
  }

  async removeLogo(id: string): Promise<AdminPartnerView> {
    await this.mustFind(id);
    await this.partners.update(
      { id },
      {
        logo: null,
        logoHash: null,
        logoMime: null,
        logoWidth: null,
        logoHeight: null,
        logoBytes: null,
      },
    );
    await this.invalidate();
    return this.toAdmin(await this.mustFind(id), new Date());
  }

  async reorder(ids: string[]): Promise<{ items: AdminPartnerView[] }> {
    const lower = ids.map((i) => i.toLowerCase());
    if (new Set(lower).size !== lower.length) {
      throw new BadRequestException('Duplicate partner id in the list');
    }
    // Must be the FULL list: a partial list would leave the others with
    // colliding sortOrder values.
    const [found, total] = await Promise.all([
      this.partners
        .createQueryBuilder('p')
        .where('p.id IN (:...ids)', { ids: lower })
        .getCount(),
      this.partners.count(),
    ]);
    if (found !== lower.length) {
      throw new BadRequestException('Unknown partner id in the list');
    }
    if (found !== total) {
      throw new BadRequestException(
        `Send every partner id in the new order (${total} expected, got ${found})`,
      );
    }
    await this.partners.query(
      `UPDATE promo_partners p SET "sortOrder" = v.ord - 1, "updatedAt" = now()
       FROM unnest($1::uuid[]) WITH ORDINALITY AS v(id, ord)
       WHERE p.id = v.id`,
      [lower],
    );
    await this.invalidate();
    return this.adminList();
  }

  async statsReport(fromRaw?: string, toRaw?: string, now = new Date()) {
    const to = toRaw ?? utcDay(now);
    const from =
      fromRaw ??
      utcDay(new Date(Date.parse(`${to}T00:00:00Z`) - 6 * 86_400_000));
    const fromMs = Date.parse(`${from}T00:00:00Z`);
    const toMs = Date.parse(`${to}T00:00:00Z`);
    if (
      Number.isNaN(fromMs) ||
      Number.isNaN(toMs) ||
      utcDay(new Date(fromMs)) !== from ||
      utcDay(new Date(toMs)) !== to
    ) {
      throw new BadRequestException('from/to must be valid YYYY-MM-DD dates');
    }
    if (fromMs > toMs) throw new BadRequestException('from must be <= to');
    if ((toMs - fromMs) / 86_400_000 + 1 > MAX_STATS_RANGE_DAYS) {
      throw new BadRequestException(
        `The range may span at most ${MAX_STATS_RANGE_DAYS} days`,
      );
    }

    type Agg = { views: number; clicks: number; uniqueClicks: number };
    const rows: Array<
      Agg & { partnerId: string; partnerName: string; placement: string }
    > = await this.stats.query(
      `SELECT s."partnerId", p.name AS "partnerName", s.placement,
              SUM(s.views)::int AS views, SUM(s.clicks)::int AS clicks,
              SUM(s."uniqueClicks")::int AS "uniqueClicks"
       FROM promo_daily_stats s JOIN promo_partners p ON p.id = s."partnerId"
       WHERE s.day BETWEEN $1::date AND $2::date
       GROUP BY s."partnerId", p.name, s.placement
       ORDER BY "uniqueClicks" DESC, clicks DESC, views DESC, p.name ASC`,
      [from, to],
    );
    const daily: Array<Agg & { day: string }> = await this.stats.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day,
              SUM(views)::int AS views, SUM(clicks)::int AS clicks,
              SUM("uniqueClicks")::int AS "uniqueClicks"
       FROM promo_daily_stats
       WHERE day BETWEEN $1::date AND $2::date
       GROUP BY day ORDER BY day ASC`,
      [from, to],
    );

    // CTR = unique clicks / views, so repeat clicks cannot inflate it.
    const ctr = (c: number, v: number) =>
      v > 0 ? Math.round((c / v) * 10_000) / 10_000 : 0;
    const num = (a: Agg): Agg => ({
      views: Number(a.views),
      clicks: Number(a.clicks),
      uniqueClicks: Number(a.uniqueClicks),
    });
    const totals = rows.map(num).reduce(
      (acc, r) => ({
        views: acc.views + r.views,
        clicks: acc.clicks + r.clicks,
        uniqueClicks: acc.uniqueClicks + r.uniqueClicks,
      }),
      { views: 0, clicks: 0, uniqueClicks: 0 },
    );
    return {
      from,
      to,
      totals: { ...totals, ctr: ctr(totals.uniqueClicks, totals.views) },
      rows: rows.map((r) => {
        const n = num(r);
        return {
          partnerId: r.partnerId,
          partnerName: r.partnerName,
          placement: r.placement,
          ...n,
          ctr: ctr(n.uniqueClicks, n.views),
        };
      }),
      daily: daily.map((d) => ({ day: d.day, ...num(d) })),
    };
  }

  /** Data minimisation: click rows (hashed visitor ids) are not kept forever. */
  @Cron('20 3 * * *')
  async pruneOldClicks(): Promise<void> {
    // Multi-instance safe: only the instance holding the lock runs the DELETE
    // (withAdvisoryLock logs and swallows errors from the work itself).
    try {
      await withAdvisoryLock(
        this.dataSource,
        LOCK_PROMO_PRUNE,
        'promo click pruning',
        this.logger,
        async () => {
          await this.clicks.query(
            `DELETE FROM promo_clicks WHERE "createdAt" < now() - make_interval(days => $1)`,
            [CLICK_RETENTION_DAYS],
          );
        },
      );
    } catch (err) {
      this.logger.warn(`Click pruning failed: ${(err as Error).message}`);
    }
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  toAdmin(p: Partner, now: Date): AdminPartnerView {
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      affiliateUrl: p.affiliateUrl,
      promoCode: p.promoCode,
      bonusHeadline: p.bonusHeadline,
      bonusTerms: p.bonusTerms,
      paymentMethods: p.paymentMethods ?? [],
      countries: p.countries ?? [],
      placements: (p.placements ?? []).filter(isPlacement),
      weight: p.weight,
      active: p.active,
      startsAt: p.startsAt,
      endsAt: p.endsAt,
      sortOrder: p.sortOrder,
      logoUrl: logoUrlFor(p),
      logoWidth: p.logoWidth,
      logoHeight: p.logoHeight,
      logoMime: p.logoMime,
      logoBytes: p.logoBytes,
      liveNow: p.active && inDateWindow(p, now),
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }

  private requireUrl(raw: string): string {
    const url = normaliseAffiliateUrl(raw);
    if (!url) {
      throw new BadRequestException(
        'affiliateUrl must be an absolute https:// URL',
      );
    }
    return url;
  }

  private toDate(v: string | null | undefined): Date | null {
    if (v == null) return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime()))
      throw new BadRequestException('Invalid date');
    return d;
  }

  private checkWindow(startsAt: Date | null, endsAt: Date | null): void {
    if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('endsAt must be after startsAt');
    }
  }

  private async mustFind(id: string): Promise<Partner> {
    const p = await this.partners.findOne({ where: { id } });
    if (!p) throw new NotFoundException('Partner not found');
    return p;
  }

  private async assertSlugFree(slug: string, exceptId?: string): Promise<void> {
    const other = await this.partners.findOne({ where: { slug } });
    if (other && other.id !== exceptId) {
      throw new ConflictException(`The slug "${slug}" is already used`);
    }
  }

  private async saveUnique(p: Partner): Promise<Partner> {
    try {
      return await this.partners.save(p);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new ConflictException(`The slug "${p.slug}" is already used`);
      }
      throw err;
    }
  }

  /** Drop every cached placement list and the settings. */
  async invalidate(): Promise<void> {
    await Promise.all(
      [SETTINGS_KEY, ...PLACEMENTS.map(placementKey)].map((k) =>
        this.cache.del(k).catch(() => undefined),
      ),
    );
  }

  private async safeCacheGet<T>(key: string): Promise<T | undefined> {
    try {
      return (await this.cache.get<T>(key)) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private async safeCacheSet(key: string, value: unknown): Promise<void> {
    try {
      await this.cache.set(key, value, PROMO_CACHE_TTL_MS);
    } catch {
      /* cache is best-effort */
    }
  }
}
