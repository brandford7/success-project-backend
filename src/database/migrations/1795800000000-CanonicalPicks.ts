import { MigrationInterface, QueryRunner } from 'typeorm';
import { canonicalPick } from '../../tips/markets';

/**
 * Data migration: normalise existing tips' picks (and the pick catalogue) to
 * the canonical market model (tips/markets.ts): "1" / "Home Win" / category
 * "1X2" -> "Home win" / "Full Time", "Over 2.5 goals" -> "Over 2.5", "GG" ->
 * "Both teams to score: Yes", ...
 *
 *  - Idempotent: canonical values map to themselves, and the backup keeps the
 *    FIRST original value of each row (ON CONFLICT DO NOTHING).
 *  - Reversible: originals are kept in pick_canon_backup_* tables; down()
 *    restores them. Unrecognised picks are left exactly as they are.
 */
export class CanonicalPicks1795800000000 implements MigrationInterface {
  name = 'CanonicalPicks1795800000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE IF NOT EXISTS "pick_canon_backup_tips" ("tipId" uuid PRIMARY KEY, "pick" character varying(200) NOT NULL, "category" character varying(50) NOT NULL)`,
    );
    await q.query(
      `CREATE TABLE IF NOT EXISTS "pick_canon_backup_picks" ("name" character varying NOT NULL, "category" character varying NOT NULL, "usageCount" integer NOT NULL, PRIMARY KEY ("name", "category"))`,
    );

    // --- tips -----------------------------------------------------------------
    const tips = (await q.query(
      `SELECT id, pick, category FROM tips`,
    )) as Array<{ id: string; pick: string; category: string }>;
    for (const t of tips) {
      const c = canonicalPick(t.pick, t.category);
      if (!c.recognised || (c.pick === t.pick && c.category === t.category))
        continue;
      await q.query(
        `INSERT INTO pick_canon_backup_tips ("tipId", pick, category) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [t.id, t.pick, t.category],
      );
      await q.query(`UPDATE tips SET pick = $2, category = $3 WHERE id = $1`, [
        t.id,
        c.pick,
        c.category.slice(0, 50),
      ]);
    }

    // --- pick catalogue (unique name+category: merge usage on collision) ----
    const picks = (await q.query(
      `SELECT id, name, category, "usageCount" FROM picks`,
    )) as Array<{
      id: number;
      name: string;
      category: string;
      usageCount: number;
    }>;
    for (const p of picks) {
      const c = canonicalPick(p.name, p.category);
      if (!c.recognised || (c.pick === p.name && c.category === p.category))
        continue;
      await q.query(
        `INSERT INTO pick_canon_backup_picks (name, category, "usageCount") VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [p.name, p.category, p.usageCount],
      );
      await q.query(
        `INSERT INTO picks (name, category, "usageCount") VALUES ($1, $2, $3)
         ON CONFLICT (name, category) DO UPDATE SET "usageCount" = picks."usageCount" + EXCLUDED."usageCount"`,
        [c.pick, c.category, p.usageCount],
      );
      await q.query(`DELETE FROM picks WHERE id = $1`, [p.id]);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE tips t SET pick = b.pick, category = b.category FROM pick_canon_backup_tips b WHERE b."tipId" = t.id`,
    );
    await q.query(
      `INSERT INTO picks (name, category, "usageCount")
       SELECT name, category, "usageCount" FROM pick_canon_backup_picks
       ON CONFLICT (name, category) DO UPDATE SET "usageCount" = EXCLUDED."usageCount"`,
    );
    await q.query(`DROP TABLE IF EXISTS "pick_canon_backup_picks"`);
    await q.query(`DROP TABLE IF EXISTS "pick_canon_backup_tips"`);
  }
}
