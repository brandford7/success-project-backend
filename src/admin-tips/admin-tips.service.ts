import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import { DataSource, Repository } from 'typeorm';
import { Tip, TipStatus } from '../tips/entities/tip.entity';
import { TipsService } from '../tips/tips.service';
import { GamificationService } from '../gamification/gamification.service';
import { User } from '../users/entities/user.entity';
import { AdminBulkRequest } from './admin-bulk-request.entity';
import {
  AutocompleteItemDto,
  BulkCreateResponseDto,
  BulkRowResultDto,
  BulkTipRowDto,
  SettleBulkResponseDto,
  SettleRowDto,
  SettleRowResultDto,
} from './admin-tips.dto';
import { parseQuickLine, type Draft, type Vocabulary } from './quick-parse';
import { suggestStatus } from './settle-suggest';
import { canonicalPick } from '../tips/markets';
import { STRIKE_NOTE } from '../tipsters/tipsters.constants';
import { createHash } from 'crypto';

/** Splits "Home vs Away" (any separator the parser accepts) into team names. */
const TEAM_SPLIT_SQL = `'\\s+(vs\\.?|v\\.?|x|-)\\s+'`;
const VOCAB_TTL_MS = 5 * 60_000;
const MAX_LINES = 50;

@Injectable()
export class AdminTipsService {
  private readonly logger = new Logger(AdminTipsService.name);
  private vocab: { at: number; value: Vocabulary } | null = null;

  constructor(
    @InjectRepository(Tip) private readonly tips: Repository<Tip>,
    @InjectRepository(AdminBulkRequest)
    private readonly bulkRequests: Repository<AdminBulkRequest>,
    private readonly dataSource: DataSource,
    private readonly tipsService: TipsService,
    private readonly gamification: GamificationService,
  ) {}

  // ===========================================================================
  // Vocabulary (our own data only: past tips, seeded leagues, pick catalogue)
  // ===========================================================================

  async vocabulary(): Promise<Vocabulary> {
    if (this.vocab && Date.now() - this.vocab.at < VOCAB_TTL_MS)
      return this.vocab.value;
    const [teams, leagues, picks] = await Promise.all([
      this.dataSource.query<
        Array<{ name: string; uses: number; league: string | null }>
      >(
        `WITH recent AS (SELECT match, league FROM tips WHERE "tipsterId" IS NULL ORDER BY "createdAt" DESC LIMIT 5000),
              t AS (SELECT btrim(x) AS team, league FROM recent,
                    unnest(regexp_split_to_array(match, ${TEAM_SPLIT_SQL}, 'i')) AS x)
         SELECT mode() WITHIN GROUP (ORDER BY team) AS name, count(*)::int AS uses,
                mode() WITHIN GROUP (ORDER BY league) AS league
           FROM t WHERE team <> '' GROUP BY lower(team)`,
      ),
      this.dataSource.query<
        Array<{ name: string; country: string | null; uses: number }>
      >(
        `SELECT name, max(country) AS country, sum(uses)::int AS uses FROM (
           SELECT l.name, CASE WHEN count(*) OVER (PARTITION BY lower(l.name)) = 1 THEN l.country END AS country,
                  l."usageCount" AS uses FROM leagues l
           UNION ALL
           SELECT t.league, NULL, count(*)::int FROM tips t WHERE t."tipsterId" IS NULL GROUP BY t.league
         ) x GROUP BY name`,
      ),
      this.dataSource.query<
        Array<{ name: string; category: string; uses: number }>
      >(`SELECT name, category, "usageCount" AS uses FROM picks`),
    ]);
    const value: Vocabulary = {
      teams: teams.map((t) => ({ ...t, uses: Number(t.uses) })),
      leagues: leagues.map((l) => ({ ...l, uses: Number(l.uses) })),
      picks: picks.map((p) => ({ ...p, uses: Number(p.uses) })),
    };
    this.vocab = { at: Date.now(), value };
    return value;
  }

  // ===========================================================================
  // 1. Quick-post parser (drafts only, never saves)
  // ===========================================================================

  async parse(
    text: string,
    opts: {
      defaultLeague?: string;
      defaultIsVip?: boolean;
      acceptNewNames?: boolean;
    },
    now = new Date(),
  ): Promise<{ drafts: Draft[] }> {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) throw new BadRequestException('No lines to parse');
    if (lines.length > MAX_LINES)
      throw new BadRequestException(`At most ${MAX_LINES} lines per request`);
    const vocab = await this.vocabulary();
    return {
      drafts: lines.map((line) =>
        parseQuickLine(line.slice(0, 300), vocab, { now, ...opts }),
      ),
    };
  }

  // ===========================================================================
  // 2. Bulk create (one transaction, idempotent, optional partial)
  // ===========================================================================

  async bulkCreate(
    admin: User,
    key: string,
    rows: Record<string, unknown>[],
    partial: boolean,
  ): Promise<BulkCreateResponseDto> {
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ rows, partial }))
      .digest('hex');
    // Idempotency: claim the key first. A replay returns the stored result;
    // a concurrent duplicate (still running) gets 409.
    const claimed = await this.dataSource.query<Array<{ key: string }>>(
      `INSERT INTO admin_bulk_requests ("key", "actorId", kind) VALUES ($1, $2, 'bulk_create')
       ON CONFLICT ("key") DO NOTHING RETURNING "key"`,
      [key, admin.id],
    );
    if (claimed.length === 0) {
      const prior = await this.bulkRequests.findOne({ where: { key } });
      if (prior?.actorId !== admin.id)
        throw new ConflictException('Idempotency key already used');
      if (!prior.result)
        throw new ConflictException(
          'This bulk request is still being processed',
        );
      const stored = prior.result as BulkCreateResponseDto & {
        requestHash?: string;
      };
      if (stored.requestHash && stored.requestHash !== requestHash)
        throw new ConflictException(
          'This idempotency key was already used for different tips; use a new key',
        );
      const { requestHash: _h, ...pub } = stored;
      void _h;
      return { ...pub, replayed: true };
    }

    try {
      const now = new Date();
      const checked = rows.map((raw, index) =>
        this.validateRow(raw, index, now),
      );
      const valid = checked.filter((c) => c.dto);
      const results: BulkRowResultDto[] = checked.map((c) => ({
        index: c.index,
        ok: !!c.dto,
        ...(c.errors.length ? { errors: c.errors } : {}),
      }));

      let created = 0;
      if (valid.length > 0 && (partial || valid.length === rows.length)) {
        await this.dataSource.transaction(async (m) => {
          const repo = m.getRepository(Tip);
          for (const c of valid) {
            const { country, publishAt, kickoffTime, ...fields } = c.dto!;
            void country;
            const canonical = canonicalPick(fields.pick, fields.category);
            const saved = await repo.save(
              repo.create({
                ...fields,
                pick: canonical.pick,
                category: canonical.category,
                kickoffTime: new Date(kickoffTime),
                publishAt: publishAt ? new Date(publishAt) : null,
                createdBy: { id: admin.id } as User,
              }),
            );
            results[c.index] = { index: c.index, ok: true, id: saved.id };
            created++;
          }
        });
        await this.tipsService.invalidateCache();
        this.vocab = null;
      } else if (!partial && valid.length !== rows.length) {
        for (const r of results)
          if (r.ok)
            Object.assign(r, {
              ok: false,
              errors: ['Not created: other rows are invalid (all-or-nothing)'],
            });
      }

      const response: BulkCreateResponseDto = {
        idempotencyKey: key,
        created,
        replayed: false,
        results,
      };
      await this.bulkRequests.update(
        { key },
        { result: { ...response, requestHash } },
      );
      return response;
    } catch (error) {
      // Release the key so a corrected retry is possible.
      await this.bulkRequests.delete({ key }).catch(() => undefined);
      throw error;
    }
  }

  private validateRow(
    raw: Record<string, unknown>,
    index: number,
    now: Date,
  ): { index: number; dto: BulkTipRowDto | null; errors: string[] } {
    const dto = plainToInstance(BulkTipRowDto, raw);
    const errs = validateSync(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const errors = flatten(errs);
    if (errors.length === 0) {
      const kickoff = new Date(dto.kickoffTime);
      if (kickoff <= now) errors.push('kickoffTime must be in the future');
      if (dto.publishAt) {
        const pub = new Date(dto.publishAt);
        if (pub <= now) errors.push('publishAt must be in the future');
        if (pub >= kickoff) errors.push('publishAt must be before kickoffTime');
      }
    }
    return { index, dto: errors.length ? null : dto, errors };
  }

  // ===========================================================================
  // 3. Autocomplete
  // ===========================================================================

  async autocomplete(
    type: 'team' | 'league' | 'pick',
    q: string | undefined,
    limit: number,
  ): Promise<{ type: string; items: AutocompleteItemDto[] }> {
    let term = (q ?? '').trim();
    // pick aliases ("1", "gg", "o2.5") search by their canonical label
    if (type === 'pick' && term) {
      const c = canonicalPick(term);
      if (c.recognised) term = c.pick;
    }
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const prefix = `${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    let items: AutocompleteItemDto[];

    if (type === 'team') {
      // Narrow by the trigram-indexed match column first, then split teams.
      const rows = await this.dataSource.query<
        Array<{
          value: string;
          uses: number;
          lastUsedAt: Date;
          league: string | null;
        }>
      >(
        `WITH m AS (SELECT match, league, "createdAt" FROM tips
                     WHERE "tipsterId" IS NULL AND ($1 = '' OR match ILIKE $2)
                     ORDER BY "createdAt" DESC LIMIT 2000),
              t AS (SELECT btrim(x) AS team, league, "createdAt" FROM m,
                    unnest(regexp_split_to_array(match, ${TEAM_SPLIT_SQL}, 'i')) AS x)
         SELECT mode() WITHIN GROUP (ORDER BY team) AS value, count(*)::int AS uses,
                max("createdAt") AS "lastUsedAt",
                mode() WITHIN GROUP (ORDER BY league) AS league
           FROM t
          WHERE team <> '' AND ($1 = '' OR team ILIKE $2)
          GROUP BY lower(team)
          ORDER BY (lower(mode() WITHIN GROUP (ORDER BY team)) LIKE lower($3)) DESC,
                   count(*) DESC, max("createdAt") DESC
          LIMIT $4`,
        [term, like, prefix, limit],
      );
      const leagues = (await this.vocabulary()).leagues;
      items = rows.map((r) => ({
        value: r.value,
        uses: Number(r.uses),
        lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt).toISOString() : null,
        league: r.league,
        country: leagues.find((l) => l.name === r.league)?.country ?? null,
      }));
    } else if (type === 'league') {
      const rows = await this.dataSource.query<
        Array<{
          value: string;
          uses: number;
          lastUsedAt: Date | null;
          country: string | null;
        }>
      >(
        `WITH used AS (SELECT lower(league) AS k, mode() WITHIN GROUP (ORDER BY league) AS name,
                              count(*)::int AS uses, max("createdAt") AS last
                         FROM tips WHERE "tipsterId" IS NULL AND ($1 = '' OR league ILIKE $2) GROUP BY lower(league)),
              seeded AS (SELECT lower(name) AS k, min(name) AS name,
                                CASE WHEN count(*) = 1 THEN min(country) END AS country
                           FROM leagues WHERE ($1 = '' OR name ILIKE $2) GROUP BY lower(name))
         SELECT COALESCE(u.name, s.name) AS value, COALESCE(u.uses, 0) AS uses,
                u.last AS "lastUsedAt", s.country
           FROM used u FULL JOIN seeded s ON s.k = u.k
          ORDER BY (lower(COALESCE(u.name, s.name)) LIKE lower($3)) DESC,
                   COALESCE(u.uses, 0) DESC, u.last DESC NULLS LAST, 1
          LIMIT $4`,
        [term, like, prefix, limit],
      );
      items = rows.map((r) => ({
        value: r.value,
        uses: Number(r.uses),
        lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt).toISOString() : null,
        country: r.country,
      }));
    } else {
      const rows = await this.dataSource.query<
        Array<{
          value: string;
          category: string;
          uses: number;
          lastUsedAt: Date | null;
        }>
      >(
        `WITH used AS (SELECT pick, category, count(*)::int AS uses, max("createdAt") AS last
                         FROM tips WHERE "tipsterId" IS NULL AND ($1 = '' OR pick ILIKE $2) GROUP BY pick, category)
         SELECT COALESCE(u.pick, p.name) AS value, COALESCE(u.category, p.category) AS category,
                GREATEST(COALESCE(u.uses, 0), COALESCE(p."usageCount", 0)) AS uses,
                u.last AS "lastUsedAt"
           FROM used u
           FULL JOIN (SELECT * FROM picks WHERE ($1 = '' OR name ILIKE $2)) p
             ON p.name = u.pick AND p.category = u.category
          ORDER BY (lower(COALESCE(u.pick, p.name)) LIKE lower($3)) DESC,
                   3 DESC, u.last DESC NULLS LAST, 1
          LIMIT $4`,
        [term, like, prefix, limit],
      );
      items = rows.map((r) => ({
        value: r.value,
        category: r.category,
        uses: Number(r.uses),
        lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt).toISOString() : null,
      }));
    }
    return { type, items };
  }

  // ===========================================================================
  // 4. Duplicate + schedule
  // ===========================================================================

  async duplicate(id: string) {
    const tip = await this.tips.findOne({ where: { id } });
    if (!tip) throw new NotFoundException(`Tip with ID "${id}" not found`);
    const [homeTeam, awayTeam] = tip.match.split(/\s+(?:vs\.?|v\.?|x|-)\s+/i);
    return {
      match: tip.match,
      homeTeam: homeTeam ?? null,
      awayTeam: awayTeam ?? null,
      league: tip.league,
      country: null,
      pick: tip.pick,
      category: tip.category,
      odds: Number(tip.odds),
      reasoning: tip.reasoning,
      kickoffTime: null,
      isVip: tip.isVip,
      publishAt: null,
    };
  }

  async schedule(id: string, publishAt: string | null) {
    const tip = await this.tips.findOne({ where: { id } });
    if (!tip) throw new NotFoundException(`Tip with ID "${id}" not found`);
    if (publishAt !== null) {
      const at = new Date(publishAt);
      if (at <= new Date())
        throw new BadRequestException('publishAt must be in the future');
      if (at >= tip.kickoffTime)
        throw new BadRequestException('publishAt must be before kickoffTime');
      if (tip.status !== TipStatus.PENDING)
        throw new BadRequestException('Only pending tips can be scheduled');
      const isPublic = !tip.publishAt || tip.publishAt <= new Date();
      if (isPublic) {
        const [{ n }] = await this.dataSource.query<Array<{ n: number }>>(
          'SELECT count(*)::int AS n FROM predictions WHERE "tipId" = $1',
          [id],
        );
        if (n > 0)
          throw new BadRequestException(
            'This tip is already public and has predictions; it cannot be hidden again',
          );
      }
      tip.publishAt = at;
    } else {
      tip.publishAt = null; // publish now / cancel schedule
    }
    const saved = await this.tips.save(tip);
    await this.tipsService.invalidateCache();
    return {
      id: saved.id,
      publishAt: saved.publishAt,
      scheduled: !!saved.publishAt && saved.publishAt > new Date(),
    };
  }

  // ===========================================================================
  // 5. Bulk settle
  // ===========================================================================

  async settleBulk(
    rows: SettleRowDto[],
    dryRun: boolean,
  ): Promise<SettleBulkResponseDto> {
    const ids = [...new Set(rows.map((r) => r.tipId))];
    const found = await this.tips.findByIds(ids);
    const byId = new Map(found.map((t) => [t.id, t]));
    const results: SettleRowResultDto[] = [];
    const toScore: string[] = [];

    for (const row of rows) {
      const tip = byId.get(row.tipId);
      if (!tip) {
        results.push({
          tipId: row.tipId,
          ok: false,
          suggestedStatus: null,
          error: 'Tip not found',
        });
        continue;
      }
      const suggestedStatus = suggestStatus(
        tip.pick,
        tip.category,
        row.homeScore,
        row.awayScore,
      );
      if (dryRun) {
        results.push({ tipId: row.tipId, ok: true, suggestedStatus });
        continue;
      }
      if (!row.status) {
        results.push({
          tipId: row.tipId,
          ok: false,
          suggestedStatus,
          error: 'status is required (confirm won/lost/void)',
        });
        continue;
      }
      try {
        // Each row is its own atomic, idempotent transaction.
        const outcome = await this.dataSource.transaction(async (m) => {
          const [locked] = await m.query<
            Array<{
              status: string;
              kickoffTime: Date;
              tipsterId: string | null;
              withdrawnAt: Date | null;
              resultNotes: string | null;
            }>
          >(
            `SELECT status, "kickoffTime", "tipsterId", "withdrawnAt", "resultNotes" FROM tips WHERE id = $1 FOR UPDATE`,
            [row.tipId],
          );
          if (!locked) return { error: 'Tip not found' } as const;
          if (locked.tipsterId && locked.withdrawnAt)
            return { error: 'The tipster withdrew this tip' } as const;
          if (locked.tipsterId && locked.resultNotes?.startsWith(STRIKE_NOTE))
            return {
              error:
                'This tip was voided with a strike: that is final and it cannot be settled again',
            } as const;
          if (
            locked.tipsterId &&
            row.status !== 'void' &&
            locked.status === (TipStatus.PENDING as string) &&
            row.kickoffConfirmed !== true
          )
            return {
              error:
                'Confirm the real kickoff was after the tip was posted before settling a tipster tip',
            } as const;
          if (
            row.status !== 'void' &&
            new Date(locked.kickoffTime) > new Date()
          )
            return {
              error:
                'Not kicked off yet: only "void" is allowed before kickoff',
            } as const;
          if (locked.status !== (TipStatus.PENDING as string)) {
            return locked.status === row.status
              ? ({ already: true } as const)
              : ({
                  error: locked.tipsterId
                    ? `Already settled as ${locked.status}; correct it with the single settle on the settle page`
                    : `Already settled as ${locked.status}; edit the tip to correct it`,
                } as const);
          }
          await m.query(
            `UPDATE tips SET status = $2, "homeScore" = $3, "awayScore" = $4,
                    "resultNotes" = COALESCE($5, "resultNotes"), "updatedAt" = now()
              WHERE id = $1`,
            [
              row.tipId,
              row.status,
              row.homeScore,
              row.awayScore,
              row.resultNotes ?? null,
            ],
          );
          return { settled: true } as const;
        });
        if ('error' in outcome) {
          results.push({
            tipId: row.tipId,
            ok: false,
            suggestedStatus,
            error: outcome.error,
          });
        } else {
          results.push({
            tipId: row.tipId,
            ok: true,
            suggestedStatus,
            status: row.status,
            alreadySettled: 'already' in outcome,
          });
          if ('settled' in outcome) toScore.push(row.tipId);
        }
      } catch (error: unknown) {
        this.logger.error(
          `Bulk settle failed for tip ${row.tipId}`,
          String(error),
        );
        results.push({
          tipId: row.tipId,
          ok: false,
          suggestedStatus,
          error: 'Could not settle this tip',
        });
      }
    }

    if (toScore.length > 0) {
      await this.tipsService.invalidateCache();
      // After commit: score predictions and send pushes exactly once per tip
      // (settleTip itself is idempotent: settled predictions are skipped).
      for (const tipId of toScore) {
        await this.gamification
          .settleTip(tipId)
          .catch((e: unknown) =>
            this.logger.error(
              `Scoring failed for tip ${tipId}; sweep will retry`,
              String(e),
            ),
          );
      }
    }
    return { dryRun, results };
  }
}

function flatten(errors: ValidationError[], prefix = ''): string[] {
  const out: string[] = [];
  for (const e of errors) {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    if (e.constraints) out.push(...Object.values(e.constraints));
    if (e.children?.length) out.push(...flatten(e.children, path));
  }
  return out;
}
