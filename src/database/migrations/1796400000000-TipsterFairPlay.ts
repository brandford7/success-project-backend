import { MigrationInterface, QueryRunner } from 'typeorm';
import { fixtureKey } from '../../tipsters/tipster-text';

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
      const key = fixtureKey(r.match);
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
