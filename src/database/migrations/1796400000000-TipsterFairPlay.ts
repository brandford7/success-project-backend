import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The fixture key as it was when this migration was written, frozen here so
 * the backfill does not change when the live text filter changes
 * (tipsters/tipster-text.ts fixtureKey). Lower case, invisible characters,
 * accents and apostrophes removed, any script's digits as ASCII, "vs" / "v" /
 * "-" / "x" as the separator, dots and FC / AFC / CF / SC / The dropped,
 * either team order.
 */
function frozenFixtureKey(match: string): string | null {
  let s = String(match ?? '')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '');
  s = s.replace(/\p{Nd}/gu, (ch) => {
    if (ch >= '0' && ch <= '9') return ch;
    const cp = ch.codePointAt(0)!;
    let v = 0;
    while (v < 9 && /\p{Nd}/u.test(String.fromCodePoint(cp - v - 1))) v++;
    return String(v);
  });
  s = s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['\u2018\u2019\u02BC`]/g, '');
  const parts = s.split(/\s+(?:vs?\.?|x|-|\u2013|\u2014)\s+/);
  if (parts.length !== 2) return null;
  const affixes = new Set(['fc', 'afc', 'cf', 'sc', 'the']);
  const team = (p: string) =>
    p
      .replace(/\./g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !affixes.has(w))
      .join(' ');
  const a = team(parts[0]);
  const b = team(parts[1]);
  if (!a || !b || a === b) return null;
  return [a, b].sort().join(' | ');
}

/**
 * Tipster fair play (second QA pass):
 * - tips.fixtureKey: normalised "team a | team b" (order and affixes ignored).
 *   One tip per tipster per fixture and kickoff day, whatever the market
 *   (UQ_tips_tipster_fixture replaces UQ_tips_tipster_dup, which allowed a
 *   tipster to post both sides of a match).
 * - tips.withdrawnAt: a tipster withdraws instead of deleting (soft delete).
 * - tips.oddsCorrectedAt: an admin set the odds to the real price.
 * - tipster_tip_edits.actor / reason: admin corrections share the edit log.
 * - tipster_profiles.pendingBio / pendingLeagues: bio and league edits wait
 *   for admin review like the display name.
 * Backfill: the key of every existing tipster tip; a later duplicate of the
 * same fixture and day keeps a NULL key so the unique index can be built.
 *
 * Rolling back is refused while any tip is withdrawn: down() drops
 * withdrawnAt, which would publish those tips again as live tips. Delete the
 * withdrawn tips first if a rollback is really needed.
 */
export class TipsterFairPlay1796400000000 implements MigrationInterface {
  name = 'TipsterFairPlay1796400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "tips"
         ADD "fixtureKey" character varying(200),
         ADD "withdrawnAt" TIMESTAMP WITH TIME ZONE,
         ADD "oddsCorrectedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await q.query(
      `ALTER TABLE "tipster_tip_edits"
         ADD "actor" character varying(10) NOT NULL DEFAULT 'tipster',
         ADD "reason" character varying(400)`,
    );
    await q.query(
      `ALTER TABLE "tipster_profiles"
         ADD "pendingBio" character varying(400),
         ADD "pendingLeagues" text array`,
    );

    const rows = (await q.query(
      `SELECT id, "tipsterId", match, ("kickoffTime" AT TIME ZONE 'UTC')::date::text AS day
         FROM "tips" WHERE "tipsterId" IS NOT NULL
        ORDER BY "createdAt" ASC, id ASC`,
    )) as Array<{ id: string; tipsterId: string; match: string; day: string }>;
    const seen = new Set<string>();
    for (const r of rows) {
      const key = frozenFixtureKey(r.match);
      if (!key) continue;
      const slot = `${r.tipsterId}|${key}|${r.day}`;
      if (seen.has(slot)) continue;
      seen.add(slot);
      await q.query(`UPDATE "tips" SET "fixtureKey" = $1 WHERE id = $2`, [
        key.slice(0, 200),
        r.id,
      ]);
    }

    await q.query(`DROP INDEX IF EXISTS "UQ_tips_tipster_dup"`);
    await q.query(
      `CREATE UNIQUE INDEX "UQ_tips_tipster_fixture" ON "tips" ("tipsterId", "fixtureKey", (("kickoffTime" AT TIME ZONE 'UTC')::date)) WHERE "tipsterId" IS NOT NULL AND "fixtureKey" IS NOT NULL`,
    );
    await q.query(
      `CREATE INDEX "IDX_tips_fixture_key" ON "tips" ("fixtureKey") WHERE "fixtureKey" IS NOT NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    const [{ n }] = (await q.query(
      `SELECT count(*)::int AS n FROM "tips" WHERE "withdrawnAt" IS NOT NULL`,
    )) as Array<{ n: number }>;
    if (n > 0)
      throw new Error(
        `TipsterFairPlay rollback refused: ${n} withdrawn tipster tip(s) would be published again once withdrawnAt is dropped. Delete them first if the rollback is really needed.`,
      );
    await q.query(`DROP INDEX IF EXISTS "IDX_tips_fixture_key"`);
    await q.query(`DROP INDEX IF EXISTS "UQ_tips_tipster_fixture"`);
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_tips_tipster_dup" ON "tips" ("tipsterId", lower("match"), "pick", (("kickoffTime" AT TIME ZONE 'UTC')::date)) WHERE "tipsterId" IS NOT NULL`,
    );
    await q.query(
      `ALTER TABLE "tipster_profiles" DROP COLUMN "pendingLeagues", DROP COLUMN "pendingBio"`,
    );
    await q.query(
      `ALTER TABLE "tipster_tip_edits" DROP COLUMN "reason", DROP COLUMN "actor"`,
    );
    await q.query(
      `ALTER TABLE "tips" DROP COLUMN "oddsCorrectedAt", DROP COLUMN "withdrawnAt", DROP COLUMN "fixtureKey"`,
    );
  }
}
