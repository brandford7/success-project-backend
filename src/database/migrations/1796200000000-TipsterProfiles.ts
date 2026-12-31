import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tipster marketplace, stage 1 (free tips only):
 *  - tipster_profiles: one per user who applied (pending / active / rejected /
 *    suspended), public handle, display name, bio, leagues
 *  - tips."tipsterId": NULL = a house tip posted by an admin (every existing
 *    tip); set = a tipster's own tip. Deleting a profile deletes its tips, so a
 *    tipster tip can never turn into a house tip.
 *  - CHK_tips_tipster_free: tipster tips are never VIP (stage 1)
 *  - UQ_tips_tipster_dup: one tip per tipster, match, pick and kickoff day
 *  - the "tipster" role (granted on approval, removed on suspension)
 * Additive; down() removes all of it (tipster tips are deleted first).
 */
export class TipsterProfiles1796200000000 implements MigrationInterface {
  name = 'TipsterProfiles1796200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TYPE "tipster_profiles_status_enum" AS ENUM ('pending', 'active', 'rejected', 'suspended')`,
    );
    await q.query(
      `CREATE TABLE "tipster_profiles" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "userId" uuid NOT NULL,
        "handle" character varying(24) NOT NULL,
        "displayName" character varying(40) NOT NULL,
        "bio" character varying(400) NOT NULL DEFAULT '',
        "leagues" text array NOT NULL DEFAULT '{}',
        "status" "tipster_profiles_status_enum" NOT NULL DEFAULT 'pending',
        "appliedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "reviewedAt" TIMESTAMP WITH TIME ZONE,
        "reviewedById" uuid,
        "approvedAt" TIMESTAMP WITH TIME ZONE,
        "rejectionReason" character varying(400),
        "suspendedReason" character varying(400),
        "paidApprovedAt" TIMESTAMP WITH TIME ZONE,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_tipster_profiles_user" UNIQUE ("userId"),
        CONSTRAINT "UQ_tipster_profiles_handle" UNIQUE ("handle"),
        CONSTRAINT "CHK_tipster_profiles_handle" CHECK ("handle" ~ '^[a-z0-9_-]{3,24}$'),
        CONSTRAINT "PK_tipster_profiles_id" PRIMARY KEY ("id")
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_tipster_profiles_status" ON "tipster_profiles" ("status")`,
    );
    await q.query(
      `ALTER TABLE "tipster_profiles" ADD CONSTRAINT "FK_tipster_profiles_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "tipster_profiles" ADD CONSTRAINT "FK_tipster_profiles_reviewer" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );

    await q.query(`ALTER TABLE "tips" ADD "tipsterId" uuid`);
    await q.query(
      `ALTER TABLE "tips" ADD CONSTRAINT "FK_tips_tipster" FOREIGN KEY ("tipsterId") REFERENCES "tipster_profiles"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await q.query(
      `ALTER TABLE "tips" ADD CONSTRAINT "CHK_tips_tipster_free" CHECK ("tipsterId" IS NULL OR "isVip" = false)`,
    );
    await q.query(
      `CREATE INDEX "IDX_tips_tipster_kickoff" ON "tips" ("tipsterId", "kickoffTime") WHERE "tipsterId" IS NOT NULL`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "UQ_tips_tipster_dup" ON "tips" ("tipsterId", lower("match"), "pick", (("kickoffTime" AT TIME ZONE 'UTC')::date)) WHERE "tipsterId" IS NOT NULL`,
    );

    await q.query(
      `INSERT INTO "roles" ("name", "description") VALUES ('tipster', 'Approved tipster: may post free tips') ON CONFLICT ("name") DO NOTHING`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM "user_roles" WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "name" = 'tipster')`,
    );
    await q.query(`DELETE FROM "roles" WHERE "name" = 'tipster'`);
    await q.query(`DELETE FROM "tips" WHERE "tipsterId" IS NOT NULL`);
    await q.query(`DROP INDEX IF EXISTS "UQ_tips_tipster_dup"`);
    await q.query(`DROP INDEX IF EXISTS "IDX_tips_tipster_kickoff"`);
    await q.query(
      `ALTER TABLE "tips" DROP CONSTRAINT IF EXISTS "CHK_tips_tipster_free"`,
    );
    await q.query(
      `ALTER TABLE "tips" DROP CONSTRAINT IF EXISTS "FK_tips_tipster"`,
    );
    await q.query(`ALTER TABLE "tips" DROP COLUMN IF EXISTS "tipsterId"`);
    await q.query(`DROP TABLE IF EXISTS "tipster_profiles"`);
    await q.query(`DROP TYPE IF EXISTS "tipster_profiles_status_enum"`);
  }
}
