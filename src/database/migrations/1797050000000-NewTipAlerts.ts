import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Automatic "new tips are up" pushes (NotificationTipAlertsService):
 *  - notification_preferences."newFreeTips" (default on, like every other type);
 *  - notification_log type 'new_free_tips';
 *  - tip_alert_batches: one row per grouped announcement (free or VIP), created
 *    when the ~10-minute collection window closes;
 *  - tip_alert_items: which tip went into which batch. The PRIMARY KEY on
 *    "tipId" is the cross-instance claim: a tip can be batched once, ever.
 *    "batchId" NULL = a tip that was already public when this shipped; those
 *    are seeded below so deploying never announces old tips.
 * Additive; down() drops the tables and the column (the enum value stays:
 * Postgres cannot drop one, and an unused value is harmless).
 */
export class NewTipAlerts1797050000000 implements MigrationInterface {
  name = 'NewTipAlerts1797050000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "newFreeTips" boolean NOT NULL DEFAULT true`,
    );
    // PG 12+ allows this inside the migration transaction (the value is not used here).
    await q.query(
      `ALTER TYPE "public"."notification_log_type_enum" ADD VALUE IF NOT EXISTS 'new_free_tips'`,
    );
    await q.query(
      `CREATE TABLE "tip_alert_batches" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "kind" character varying(8) NOT NULL,
        "tipCount" integer NOT NULL DEFAULT 0,
        "releasedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_tip_alert_batches_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_tip_alert_batches_kind" CHECK ("kind" IN ('free', 'vip'))
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_tip_alert_batches_kind_released" ON "tip_alert_batches" ("kind", "releasedAt")`,
    );
    await q.query(
      `CREATE TABLE "tip_alert_items" (
        "tipId" uuid NOT NULL,
        "batchId" uuid,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_tip_alert_items_tip" PRIMARY KEY ("tipId"),
        CONSTRAINT "FK_tip_alert_items_tip" FOREIGN KEY ("tipId") REFERENCES "tips"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "FK_tip_alert_items_batch" FOREIGN KEY ("batchId") REFERENCES "tip_alert_batches"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_tip_alert_items_batch" ON "tip_alert_items" ("batchId") WHERE "batchId" IS NOT NULL`,
    );
    // Everything already public is treated as announced (no push on deploy).
    // Scheduled tips (publishAt in the future) are left out and get announced
    // when they go live.
    await q.query(
      `INSERT INTO "tip_alert_items" ("tipId", "batchId")
       SELECT t."id", NULL FROM "tips" t
        WHERE t."publishAt" IS NULL OR t."publishAt" <= now()
       ON CONFLICT DO NOTHING`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "tip_alert_items"`);
    await q.query(`DROP TABLE IF EXISTS "tip_alert_batches"`);
    await q.query(
      `ALTER TABLE "notification_preferences" DROP COLUMN IF EXISTS "newFreeTips"`,
    );
  }
}
