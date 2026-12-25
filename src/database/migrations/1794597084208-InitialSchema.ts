import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1794597084208 implements MigrationInterface {
  name = 'InitialSchema1794597084208';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "roles" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "name" character varying(50) NOT NULL, "description" character varying(255), "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_648e3f5447f725579d7d4ffdfb7" UNIQUE ("name"), CONSTRAINT "PK_c1433d71a4838793a49dcad46ab" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "email" character varying, "phoneNumber" character varying, "password" character varying NOT NULL, "tokenVersion" integer NOT NULL DEFAULT '0', "emailVerifiedAt" TIMESTAMP WITH TIME ZONE, "failedLoginAttempts" integer NOT NULL DEFAULT '0', "lockedUntil" TIMESTAMP WITH TIME ZONE, "lastLoginAt" TIMESTAMP WITH TIME ZONE, "isVip" boolean NOT NULL DEFAULT false, "vipExpiresAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_97672ac88f789774dd47f7c8be3" UNIQUE ("email"), CONSTRAINT "UQ_1e3d0240b49c40521aaeb953293" UNIQUE ("phoneNumber"), CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_users_created_at" ON "users" ("createdAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_users_vip_expiry" ON "users" ("vipExpiresAt") WHERE "isVip" = true`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."tips_status_enum" AS ENUM('pending', 'won', 'lost', 'void')`,
    );
    await queryRunner.query(
      `CREATE TABLE "tips" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "match" character varying(200) NOT NULL, "league" character varying(100) NOT NULL, "pick" character varying(200) NOT NULL, "category" character varying(50) NOT NULL DEFAULT 'General', "odds" numeric(5,2) NOT NULL, "reasoning" text, "kickoffTime" TIMESTAMP NOT NULL, "status" "public"."tips_status_enum" NOT NULL DEFAULT 'pending', "resultNotes" text, "homeScore" smallint, "awayScore" smallint, "isVip" boolean NOT NULL DEFAULT false, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "created_by" uuid, CONSTRAINT "PK_b63a628fdfd7517d8e58fe39199" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_tips_created_by" ON "tips" ("created_by") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_tips_vip_status_kickoff" ON "tips" ("isVip", "status", "kickoffTime") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_5cc2f0458de28df4cdf9b5f5e7" ON "tips" ("isVip") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_88fb3c4e6b5e8cee97a95d43f8" ON "tips" ("kickoffTime") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_de4e6fd43743a0f69c73704094" ON "tips" ("status") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."subscription_audit_logs_action_enum" AS ENUM('admin_grant', 'admin_extend', 'admin_revoke', 'gateway_activate', 'gateway_renew', 'user_cancel', 'user_reactivate', 'system_expire')`,
    );
    await queryRunner.query(
      `CREATE TABLE "subscription_audit_logs" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "subscriptionId" uuid, "action" "public"."subscription_audit_logs_action_enum" NOT NULL, "actorUserId" uuid, "note" character varying(500), "metadata" jsonb, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_a1672fbba8f29b4ff042b926abe" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sub_audit_user" ON "subscription_audit_logs" ("userId", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."plans_interval_enum" AS ENUM('day', 'month', 'year')`,
    );
    await queryRunner.query(
      `CREATE TABLE "plans" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "code" character varying(50) NOT NULL, "name" character varying(100) NOT NULL, "priceMinor" integer NOT NULL, "currency" character varying(3) NOT NULL, "interval" "public"."plans_interval_enum" NOT NULL, "intervalCount" integer NOT NULL DEFAULT '1', "features" jsonb NOT NULL DEFAULT '[]', "isActive" boolean NOT NULL DEFAULT true, "isPopular" boolean NOT NULL DEFAULT false, "graceDays" integer NOT NULL DEFAULT '3', "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_95f7ef3fc4c31a3545b4d825dd4" UNIQUE ("code"), CONSTRAINT "PK_3720521a81c7c24fe9b7202ba61" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_plans_active" ON "plans" ("isActive") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."subscriptions_status_enum" AS ENUM('active', 'past_due', 'cancelled', 'expired')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."subscriptions_gateway_enum" AS ENUM('paystack', 'kora', 'crypto', 'admin')`,
    );
    await queryRunner.query(
      `CREATE TABLE "subscriptions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "planId" uuid NOT NULL, "status" "public"."subscriptions_status_enum" NOT NULL DEFAULT 'active', "currentPeriodStart" TIMESTAMP WITH TIME ZONE NOT NULL, "currentPeriodEnd" TIMESTAMP WITH TIME ZONE NOT NULL, "graceEndsAt" TIMESTAMP WITH TIME ZONE, "autoRenew" boolean NOT NULL DEFAULT false, "gateway" "public"."subscriptions_gateway_enum" NOT NULL, "gatewayReference" character varying(128), "gatewayCustomerId" character varying(128), "cancelledAt" TIMESTAMP WITH TIME ZONE, "adminNote" character varying(255), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_a87248d73155605cf782be9ee5e" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_subscriptions_gateway_ref" ON "subscriptions" ("gateway", "gatewayReference") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_subscriptions_period_end" ON "subscriptions" ("currentPeriodEnd") WHERE status IN ('active', 'past_due')`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_subscriptions_user_status" ON "subscriptions" ("userId", "status") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."transactions_gateway_enum" AS ENUM('paystack', 'kora', 'crypto', 'admin')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."transactions_status_enum" AS ENUM('pending', 'succeeded', 'failed', 'refunded')`,
    );
    await queryRunner.query(
      `CREATE TABLE "transactions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "planId" uuid, "subscriptionId" uuid, "gateway" "public"."transactions_gateway_enum" NOT NULL, "gatewayReference" character varying(128) NOT NULL, "status" "public"."transactions_status_enum" NOT NULL DEFAULT 'pending', "expectedAmountMinor" integer NOT NULL, "paidAmountMinor" integer, "currency" character varying(3) NOT NULL, "gatewayMetadata" jsonb, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "verifiedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_a219afd8dd77ed80f5a862f1db9" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_transactions_user" ON "transactions" ("userId", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_transactions_gateway_ref" ON "transactions" ("gateway", "gatewayReference") `,
    );
    await queryRunner.query(
      `CREATE TABLE "picks" ("id" SERIAL NOT NULL, "name" character varying NOT NULL, "category" character varying NOT NULL, "usageCount" integer NOT NULL DEFAULT '0', "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_84fb37419ecb991d6adfb358f94" UNIQUE ("name", "category"), CONSTRAINT "PK_3e9953ba017bf0d7b7cdde41718" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_game_profiles" ("userId" uuid NOT NULL, "totalPoints" integer NOT NULL DEFAULT '0', "level" integer NOT NULL DEFAULT '1', "predictionsSettled" integer NOT NULL DEFAULT '0', "predictionsCorrect" integer NOT NULL DEFAULT '0', "currentWinStreak" integer NOT NULL DEFAULT '0', "longestWinStreak" integer NOT NULL DEFAULT '0', "currentLoginStreak" integer NOT NULL DEFAULT '0', "longestLoginStreak" integer NOT NULL DEFAULT '0', "lastLoginDate" date, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_e33e0ad920b05c895191908fb70" PRIMARY KEY ("userId"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "leagues" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "name" character varying(255) NOT NULL, "country" character varying(100) NOT NULL, "usageCount" integer NOT NULL DEFAULT '0', "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_2275e1e3e32e9223298c3a0b514" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_0b8c539f2ea2a8ff6758376813" ON "leagues" ("country", "name") `,
    );
    await queryRunner.query(
      `CREATE TABLE "badges" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "code" character varying(50) NOT NULL, "name" character varying(100) NOT NULL, "description" character varying(255) NOT NULL, "icon" character varying(50) NOT NULL DEFAULT 'trophy', "unlockRule" jsonb NOT NULL, "isActive" boolean NOT NULL DEFAULT true, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_48fe47e292737e09162b08c4f7c" UNIQUE ("code"), CONSTRAINT "PK_8a651318b8de577e8e217676466" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_badges" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "badgeId" uuid NOT NULL, "unlockedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "uq_user_badges_user_badge" UNIQUE ("userId", "badgeId"), CONSTRAINT "PK_0ca139216824d745a930065706a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_user_badges_user" ON "user_badges" ("userId") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."predictions_predictedoutcome_enum" AS ENUM('win', 'lose', 'void')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."predictions_status_enum" AS ENUM('pending', 'correct', 'incorrect', 'void')`,
    );
    await queryRunner.query(
      `CREATE TABLE "predictions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "tipId" uuid NOT NULL, "predictedOutcome" "public"."predictions_predictedoutcome_enum" NOT NULL, "predictedHomeScore" smallint, "predictedAwayScore" smallint, "status" "public"."predictions_status_enum" NOT NULL DEFAULT 'pending', "pointsAwarded" integer, "settledAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "uq_predictions_user_tip" UNIQUE ("userId", "tipId"), CONSTRAINT "PK_b92c9e4db595214b289f5e28adc" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_predictions_user_created" ON "predictions" ("userId", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_predictions_tip_unsettled" ON "predictions" ("tipId") WHERE "settledAt" IS NULL`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."points_ledger_entries_source_enum" AS ENUM('prediction_settled', 'daily_login', 'streak_bonus', 'badge_unlock', 'admin_adjust')`,
    );
    await queryRunner.query(
      `CREATE TABLE "points_ledger_entries" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "source" "public"."points_ledger_entries_source_enum" NOT NULL, "referenceId" character varying(100), "points" integer NOT NULL, "description" character varying(255), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "uq_points_ledger_idempotency" UNIQUE ("userId", "source", "referenceId"), CONSTRAINT "PK_1c232ef24c83dcb7a3a649d4e0a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_points_ledger_user_created" ON "points_ledger_entries" ("userId", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."leaderboard_entries_period_enum" AS ENUM('all_time', 'monthly', 'weekly')`,
    );
    await queryRunner.query(
      `CREATE TABLE "leaderboard_entries" ("period" "public"."leaderboard_entries_period_enum" NOT NULL, "periodKey" character varying(20) NOT NULL, "userId" uuid NOT NULL, "rank" integer NOT NULL, "points" integer NOT NULL, "computedAt" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_7bd0adf890592a90862b2611462" PRIMARY KEY ("period", "periodKey", "userId"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_leaderboard_period_rank" ON "leaderboard_entries" ("period", "periodKey", "rank") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."user_tokens_type_enum" AS ENUM('password_reset', 'email_verification')`,
    );
    await queryRunner.query(
      `CREATE TABLE "user_tokens" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "type" "public"."user_tokens_type_enum" NOT NULL, "tokenHash" character varying(64) NOT NULL, "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, "consumedAt" TIMESTAMP WITH TIME ZONE, "requestIp" character varying(64), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_63764db9d9aaa4af33e07b2f4bf" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_user_tokens_expires" ON "user_tokens" ("expiresAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_user_tokens_user_type" ON "user_tokens" ("userId", "type") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_user_tokens_type_hash" ON "user_tokens" ("type", "tokenHash") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."refresh_tokens_revokedreason_enum" AS ENUM('rotated', 'logout', 'logout_all', 'password_changed', 'reuse_detected', 'family_revoked', 'admin_revoked')`,
    );
    await queryRunner.query(
      `CREATE TABLE "refresh_tokens" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "tokenHash" character varying(64) NOT NULL, "familyId" uuid NOT NULL, "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, "revokedAt" TIMESTAMP WITH TIME ZONE, "revokedReason" "public"."refresh_tokens_revokedreason_enum", "replacedById" uuid, "userAgent" character varying(300), "ipAddress" character varying(64), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastUsedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_7d8bee0204106019488c4c50ffa" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_refresh_tokens_expires" ON "refresh_tokens" ("expiresAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_refresh_tokens_user_active" ON "refresh_tokens" ("userId", "revokedAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_refresh_tokens_family" ON "refresh_tokens" ("familyId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_refresh_tokens_hash" ON "refresh_tokens" ("tokenHash") `,
    );
    await queryRunner.query(
      `CREATE TABLE "user_roles" ("user_id" uuid NOT NULL, "role_id" uuid NOT NULL, CONSTRAINT "PK_23ed6f04fe43066df08379fd034" PRIMARY KEY ("user_id", "role_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_87b8888186ca9769c960e92687" ON "user_roles" ("user_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_b23c65e50a758245a33ee35fda" ON "user_roles" ("role_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "tips" ADD CONSTRAINT "FK_b1739ca07548156be55a013d3f0" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscription_audit_logs" ADD CONSTRAINT "FK_a6ba124092b1aead6038590b61b" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscriptions" ADD CONSTRAINT "FK_fbdba4e2ac694cf8c9cecf4dc84" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscriptions" ADD CONSTRAINT "FK_7536cba909dd7584a4640cad7d5" FOREIGN KEY ("planId") REFERENCES "plans"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "FK_6bb58f2b6e30cb51a6504599f41" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "FK_43771d706542ae6e309f3ff8bbb" FOREIGN KEY ("planId") REFERENCES "plans"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD CONSTRAINT "FK_68b3182f3f5d4d5a0f41c12139b" FOREIGN KEY ("subscriptionId") REFERENCES "subscriptions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_game_profiles" ADD CONSTRAINT "FK_e33e0ad920b05c895191908fb70" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_badges" ADD CONSTRAINT "FK_7043fd1cb64ec3f5ebdb878966c" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_badges" ADD CONSTRAINT "FK_bd34ef334baea6f589a53438a1e" FOREIGN KEY ("badgeId") REFERENCES "badges"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "predictions" ADD CONSTRAINT "FK_cd3302a5d7d146da1e001ace2bd" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "predictions" ADD CONSTRAINT "FK_12d1cd46d896882a6e546c300ae" FOREIGN KEY ("tipId") REFERENCES "tips"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "points_ledger_entries" ADD CONSTRAINT "FK_6a8bb60d06091b23e9844783865" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "leaderboard_entries" ADD CONSTRAINT "FK_e0e0d8d4021f8b3dc45d98d67c0" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_tokens" ADD CONSTRAINT "FK_92ce9a299624e4c4ffd99b645b6" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD CONSTRAINT "FK_610102b60fea1455310ccd299de" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_roles" ADD CONSTRAINT "FK_87b8888186ca9769c960e926870" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_roles" ADD CONSTRAINT "FK_b23c65e50a758245a33ee35fda1" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_roles" DROP CONSTRAINT "FK_b23c65e50a758245a33ee35fda1"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_roles" DROP CONSTRAINT "FK_87b8888186ca9769c960e926870"`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP CONSTRAINT "FK_610102b60fea1455310ccd299de"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_tokens" DROP CONSTRAINT "FK_92ce9a299624e4c4ffd99b645b6"`,
    );
    await queryRunner.query(
      `ALTER TABLE "leaderboard_entries" DROP CONSTRAINT "FK_e0e0d8d4021f8b3dc45d98d67c0"`,
    );
    await queryRunner.query(
      `ALTER TABLE "points_ledger_entries" DROP CONSTRAINT "FK_6a8bb60d06091b23e9844783865"`,
    );
    await queryRunner.query(
      `ALTER TABLE "predictions" DROP CONSTRAINT "FK_12d1cd46d896882a6e546c300ae"`,
    );
    await queryRunner.query(
      `ALTER TABLE "predictions" DROP CONSTRAINT "FK_cd3302a5d7d146da1e001ace2bd"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_badges" DROP CONSTRAINT "FK_bd34ef334baea6f589a53438a1e"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_badges" DROP CONSTRAINT "FK_7043fd1cb64ec3f5ebdb878966c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_game_profiles" DROP CONSTRAINT "FK_e33e0ad920b05c895191908fb70"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "FK_68b3182f3f5d4d5a0f41c12139b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "FK_43771d706542ae6e309f3ff8bbb"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" DROP CONSTRAINT "FK_6bb58f2b6e30cb51a6504599f41"`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscriptions" DROP CONSTRAINT "FK_7536cba909dd7584a4640cad7d5"`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscriptions" DROP CONSTRAINT "FK_fbdba4e2ac694cf8c9cecf4dc84"`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscription_audit_logs" DROP CONSTRAINT "FK_a6ba124092b1aead6038590b61b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "tips" DROP CONSTRAINT "FK_b1739ca07548156be55a013d3f0"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_b23c65e50a758245a33ee35fda"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_87b8888186ca9769c960e92687"`,
    );
    await queryRunner.query(`DROP TABLE "user_roles"`);
    await queryRunner.query(`DROP INDEX "public"."idx_refresh_tokens_hash"`);
    await queryRunner.query(`DROP INDEX "public"."idx_refresh_tokens_family"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_refresh_tokens_user_active"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_refresh_tokens_expires"`);
    await queryRunner.query(`DROP TABLE "refresh_tokens"`);
    await queryRunner.query(
      `DROP TYPE "public"."refresh_tokens_revokedreason_enum"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_user_tokens_type_hash"`);
    await queryRunner.query(`DROP INDEX "public"."idx_user_tokens_user_type"`);
    await queryRunner.query(`DROP INDEX "public"."idx_user_tokens_expires"`);
    await queryRunner.query(`DROP TABLE "user_tokens"`);
    await queryRunner.query(`DROP TYPE "public"."user_tokens_type_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_leaderboard_period_rank"`,
    );
    await queryRunner.query(`DROP TABLE "leaderboard_entries"`);
    await queryRunner.query(
      `DROP TYPE "public"."leaderboard_entries_period_enum"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_points_ledger_user_created"`,
    );
    await queryRunner.query(`DROP TABLE "points_ledger_entries"`);
    await queryRunner.query(
      `DROP TYPE "public"."points_ledger_entries_source_enum"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_predictions_tip_unsettled"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_predictions_user_created"`,
    );
    await queryRunner.query(`DROP TABLE "predictions"`);
    await queryRunner.query(`DROP TYPE "public"."predictions_status_enum"`);
    await queryRunner.query(
      `DROP TYPE "public"."predictions_predictedoutcome_enum"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_user_badges_user"`);
    await queryRunner.query(`DROP TABLE "user_badges"`);
    await queryRunner.query(`DROP TABLE "badges"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_0b8c539f2ea2a8ff6758376813"`,
    );
    await queryRunner.query(`DROP TABLE "leagues"`);
    await queryRunner.query(`DROP TABLE "user_game_profiles"`);
    await queryRunner.query(`DROP TABLE "picks"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_transactions_gateway_ref"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_transactions_user"`);
    await queryRunner.query(`DROP TABLE "transactions"`);
    await queryRunner.query(`DROP TYPE "public"."transactions_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."transactions_gateway_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_subscriptions_user_status"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_subscriptions_period_end"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_subscriptions_gateway_ref"`,
    );
    await queryRunner.query(`DROP TABLE "subscriptions"`);
    await queryRunner.query(`DROP TYPE "public"."subscriptions_gateway_enum"`);
    await queryRunner.query(`DROP TYPE "public"."subscriptions_status_enum"`);
    await queryRunner.query(`DROP INDEX "public"."idx_plans_active"`);
    await queryRunner.query(`DROP TABLE "plans"`);
    await queryRunner.query(`DROP TYPE "public"."plans_interval_enum"`);
    await queryRunner.query(`DROP INDEX "public"."idx_sub_audit_user"`);
    await queryRunner.query(`DROP TABLE "subscription_audit_logs"`);
    await queryRunner.query(
      `DROP TYPE "public"."subscription_audit_logs_action_enum"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_de4e6fd43743a0f69c73704094"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_88fb3c4e6b5e8cee97a95d43f8"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_5cc2f0458de28df4cdf9b5f5e7"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_tips_vip_status_kickoff"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_tips_created_by"`);
    await queryRunner.query(`DROP TABLE "tips"`);
    await queryRunner.query(`DROP TYPE "public"."tips_status_enum"`);
    await queryRunner.query(`DROP INDEX "public"."idx_users_vip_expiry"`);
    await queryRunner.query(`DROP INDEX "public"."idx_users_created_at"`);
    await queryRunner.query(`DROP TABLE "users"`);
    await queryRunner.query(`DROP TABLE "roles"`);
  }
}
