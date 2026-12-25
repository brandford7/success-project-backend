import { MigrationInterface, QueryRunner } from 'typeorm';

export class WebPushNotifications1795259881892 implements MigrationInterface {
  name = 'WebPushNotifications1795259881892';

  /**
   * Idempotent on purpose: a database migrated by hand from the legacy
   * synchronize schema may already contain these objects (BACKEND_CHANGES.md
   * section 5). IF NOT EXISTS / duplicate guards make that case a no-op
   * instead of "relation already exists" rolling back the whole run. The
   * resulting schema is identical to the plain CREATE statements.
   */
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "push_subscriptions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "endpointHash" character varying(64) NOT NULL, "endpointEnc" text NOT NULL, "p256dhEnc" text NOT NULL, "authEnc" text NOT NULL, "endpointHost" character varying(100) NOT NULL, "deviceLabel" character varying(120), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastSuccessAt" TIMESTAMP WITH TIME ZONE, "failureCount" integer NOT NULL DEFAULT '0', "revokedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_757fc8f00c34f66832668dc2e53" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_push_subscriptions_user_active" ON "push_subscriptions" ("userId") WHERE "revokedAt" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_push_subscriptions_endpoint_hash" ON "push_subscriptions" ("endpointHash") `,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "notification_preferences" ("userId" uuid NOT NULL, "kickoffReminders" boolean NOT NULL DEFAULT true, "predictionSettled" boolean NOT NULL DEFAULT true, "streakAtRisk" boolean NOT NULL DEFAULT true, "vipExpiry" boolean NOT NULL DEFAULT true, "newVipTips" boolean NOT NULL DEFAULT true, "quietHoursEnabled" boolean NOT NULL DEFAULT true, "quietHoursStart" smallint NOT NULL DEFAULT '22', "quietHoursEnd" smallint NOT NULL DEFAULT '8', "timezone" character varying(64) NOT NULL DEFAULT 'UTC', "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b70c44e8b00757584a393225593" PRIMARY KEY ("userId"))`,
    );
    await queryRunner.query(
      `DO $$ BEGIN CREATE TYPE "public"."notification_log_type_enum" AS ENUM('kickoff_reminder', 'prediction_settled', 'streak_at_risk', 'vip_expiring', 'vip_expired', 'new_vip_tips', 'test'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    );
    await queryRunner.query(
      `DO $$ BEGIN CREATE TYPE "public"."notification_log_status_enum" AS ENUM('pending', 'sent', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "notification_log" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "type" "public"."notification_log_type_enum" NOT NULL, "dedupeKey" character varying(200) NOT NULL, "status" "public"."notification_log_status_enum" NOT NULL DEFAULT 'pending', "attempts" integer NOT NULL DEFAULT '1', "delivered" integer NOT NULL DEFAULT '0', "meta" jsonb, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_6f761cfbbd064e0f326960877d6" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_notification_log_type_created" ON "notification_log" ("type", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_notification_log_user_created" ON "notification_log" ("userId", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_notification_log_dedupe_key" ON "notification_log" ("dedupeKey") `,
    );
    await queryRunner.query(
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_4cc061875e9eecc311a94b3e431') THEN ALTER TABLE "push_subscriptions" ADD CONSTRAINT "FK_4cc061875e9eecc311a94b3e431" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION; END IF; END $$`,
    );
    await queryRunner.query(
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_b70c44e8b00757584a393225593') THEN ALTER TABLE "notification_preferences" ADD CONSTRAINT "FK_b70c44e8b00757584a393225593" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION; END IF; END $$`,
    );
    await queryRunner.query(
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_2f40110b0e8bd7f9e6ec23c930d') THEN ALTER TABLE "notification_log" ADD CONSTRAINT "FK_2f40110b0e8bd7f9e6ec23c930d" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION; END IF; END $$`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_log" DROP CONSTRAINT "FK_2f40110b0e8bd7f9e6ec23c930d"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_preferences" DROP CONSTRAINT "FK_b70c44e8b00757584a393225593"`,
    );
    await queryRunner.query(
      `ALTER TABLE "push_subscriptions" DROP CONSTRAINT "FK_4cc061875e9eecc311a94b3e431"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."uq_notification_log_dedupe_key"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_notification_log_user_created"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_notification_log_type_created"`,
    );
    await queryRunner.query(`DROP TABLE "notification_log"`);
    await queryRunner.query(
      `DROP TYPE "public"."notification_log_status_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."notification_log_type_enum"`);
    await queryRunner.query(`DROP TABLE "notification_preferences"`);
    await queryRunner.query(
      `DROP INDEX "public"."uq_push_subscriptions_endpoint_hash"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_push_subscriptions_user_active"`,
    );
    await queryRunner.query(`DROP TABLE "push_subscriptions"`);
  }
}
