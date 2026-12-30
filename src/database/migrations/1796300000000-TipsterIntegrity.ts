import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tipster stage 1 hardening (QA fixes):
 * - tipster_tip_edits: append-only log of tip edits (pick, odds, reasoning)
 * - tipster_profile_edits: log of bio / leagues / display-name changes
 * - tipster_daily_posts: posts per UTC day, deleted tips included (daily cap)
 * - tipster_profiles: pendingDisplayName, strikes, lastStrikeReason, lastStrikeAt
 * Backfills today's daily counts from existing tips.
 */
export class TipsterIntegrity1796300000000 implements MigrationInterface {
  name = 'TipsterIntegrity1796300000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "tipster_profiles"
         ADD "pendingDisplayName" character varying(40),
         ADD "strikes" integer NOT NULL DEFAULT 0,
         ADD "lastStrikeReason" character varying(400),
         ADD "lastStrikeAt" TIMESTAMP WITH TIME ZONE`,
    );
    await q.query(
      `CREATE TABLE "tipster_tip_edits" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "tipId" uuid NOT NULL,
        "tipsterId" uuid NOT NULL,
        "changes" jsonb NOT NULL,
        "editedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_tipster_tip_edits_id" PRIMARY KEY ("id")
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_tipster_tip_edits_tip" ON "tipster_tip_edits" ("tipId", "editedAt")`,
    );
    await q.query(
      `ALTER TABLE "tipster_tip_edits" ADD CONSTRAINT "FK_tipster_tip_edits_tip" FOREIGN KEY ("tipId") REFERENCES "tips"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "tipster_tip_edits" ADD CONSTRAINT "FK_tipster_tip_edits_tipster" FOREIGN KEY ("tipsterId") REFERENCES "tipster_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await q.query(
      `CREATE TABLE "tipster_profile_edits" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "profileId" uuid NOT NULL,
        "field" character varying(20) NOT NULL,
        "action" character varying(12) NOT NULL,
        "oldValue" text,
        "newValue" text,
        "editedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_tipster_profile_edits_id" PRIMARY KEY ("id")
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_tipster_profile_edits_profile" ON "tipster_profile_edits" ("profileId", "editedAt")`,
    );
    await q.query(
      `ALTER TABLE "tipster_profile_edits" ADD CONSTRAINT "FK_tipster_profile_edits_profile" FOREIGN KEY ("profileId") REFERENCES "tipster_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await q.query(
      `CREATE TABLE "tipster_daily_posts" (
        "tipsterId" uuid NOT NULL,
        "day" date NOT NULL,
        "count" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_tipster_daily_posts" PRIMARY KEY ("tipsterId", "day")
      )`,
    );
    await q.query(
      `ALTER TABLE "tipster_daily_posts" ADD CONSTRAINT "FK_tipster_daily_posts_tipster" FOREIGN KEY ("tipsterId") REFERENCES "tipster_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // today's posts that still exist (deleted ones before this release are unknown)
    await q.query(
      `INSERT INTO "tipster_daily_posts" ("tipsterId", "day", "count")
       SELECT "tipsterId", ("createdAt" AT TIME ZONE 'UTC')::date, count(*)::int
         FROM "tips"
        WHERE "tipsterId" IS NOT NULL
        GROUP BY 1, 2`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "tipster_daily_posts"`);
    await q.query(`DROP TABLE "tipster_profile_edits"`);
    await q.query(`DROP TABLE "tipster_tip_edits"`);
    await q.query(
      `ALTER TABLE "tipster_profiles"
         DROP COLUMN "lastStrikeAt",
         DROP COLUMN "lastStrikeReason",
         DROP COLUMN "strikes",
         DROP COLUMN "pendingDisplayName"`,
    );
  }
}
