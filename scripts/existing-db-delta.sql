-- existing-db-delta.sql: ONE-TIME conversion of a LEGACY database (built by the
-- old TypeORM synchronize: users, roles, user_roles, tips, picks, leagues) to the
-- InitialSchema baseline. Reviewed and rehearsed on a restored copy of the real dev
-- database (all 255 rows identical as instants, no drift afterwards).
--
-- Follow BACKEND_CHANGES.md section 5. In short:
--   * STOP THE APP first: the ALTER ... TYPE statements rewrite users (and the
--     later migration rewrites tips) under an ACCESS EXCLUSIVE lock.
--   * Confirm BOTH the old database's zone (SHOW timezone) and the old app
--     server's zone. The values below assume UTC (Render and the dev DB are
--     UTC+0); change 'UTC' if not.
--   * It deliberately EXCLUDES everything a later migration creates: the tips
--     timestamp changes and their kickoffTime index, uq_subscriptions_one_live_per_user,
--     the web-push tables/enums/indexes/FKs, idx_subscriptions_expired_grace and
--     idx_points_ledger_created.
--   * Single transaction: on any error nothing changes.
--   psql -v ON_ERROR_STOP=1 -d <db> -f scripts/existing-db-delta.sql
\set ON_ERROR_STOP on
BEGIN;
-- Fail fast instead of queueing (and blocking everyone) behind a long transaction.
SET LOCAL lock_timeout = '10s';
ALTER TABLE "users" ALTER COLUMN "vipExpiresAt" TYPE timestamptz USING "vipExpiresAt" AT TIME ZONE 'UTC';
ALTER TABLE "users" ALTER COLUMN "createdAt"    TYPE timestamptz USING "createdAt"    AT TIME ZONE 'UTC';
ALTER TABLE "users" ALTER COLUMN "updatedAt"    TYPE timestamptz USING "updatedAt"    AT TIME ZONE 'UTC';
ALTER TABLE "users" DROP COLUMN "resetPasswordToken";
ALTER TABLE "users" DROP COLUMN "resetPasswordExpires";
CREATE TYPE "public"."plans_interval_enum" AS ENUM('day', 'month', 'year');
CREATE TABLE "plans" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "code" character varying(50) NOT NULL, "name" character varying(100) NOT NULL, "priceMinor" integer NOT NULL, "currency" character varying(3) NOT NULL, "interval" "public"."plans_interval_enum" NOT NULL, "intervalCount" integer NOT NULL DEFAULT '1', "features" jsonb NOT NULL DEFAULT '[]', "isActive" boolean NOT NULL DEFAULT true, "isPopular" boolean NOT NULL DEFAULT false, "graceDays" integer NOT NULL DEFAULT '3', "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_95f7ef3fc4c31a3545b4d825dd4" UNIQUE ("code"), CONSTRAINT "PK_3720521a81c7c24fe9b7202ba61" PRIMARY KEY ("id"));
CREATE INDEX "idx_plans_active" ON "plans" ("isActive") ;
CREATE TYPE "public"."subscriptions_status_enum" AS ENUM('active', 'past_due', 'cancelled', 'expired');
CREATE TYPE "public"."subscriptions_gateway_enum" AS ENUM('paystack', 'kora', 'crypto', 'admin');
CREATE TABLE "subscriptions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "planId" uuid NOT NULL, "status" "public"."subscriptions_status_enum" NOT NULL DEFAULT 'active', "currentPeriodStart" TIMESTAMP WITH TIME ZONE NOT NULL, "currentPeriodEnd" TIMESTAMP WITH TIME ZONE NOT NULL, "graceEndsAt" TIMESTAMP WITH TIME ZONE, "autoRenew" boolean NOT NULL DEFAULT false, "gateway" "public"."subscriptions_gateway_enum" NOT NULL, "gatewayReference" character varying(128), "gatewayCustomerId" character varying(128), "cancelledAt" TIMESTAMP WITH TIME ZONE, "adminNote" character varying(255), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_a87248d73155605cf782be9ee5e" PRIMARY KEY ("id"));
CREATE INDEX "idx_subscriptions_gateway_ref" ON "subscriptions" ("gateway", "gatewayReference") ;
CREATE INDEX "idx_subscriptions_period_end" ON "subscriptions" ("currentPeriodEnd") WHERE status IN ('active', 'past_due');
CREATE INDEX "idx_subscriptions_user_status" ON "subscriptions" ("userId", "status") ;
CREATE TYPE "public"."transactions_gateway_enum" AS ENUM('paystack', 'kora', 'crypto', 'admin');
CREATE TYPE "public"."transactions_status_enum" AS ENUM('pending', 'succeeded', 'failed', 'refunded');
CREATE TABLE "transactions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "planId" uuid, "subscriptionId" uuid, "gateway" "public"."transactions_gateway_enum" NOT NULL, "gatewayReference" character varying(128) NOT NULL, "status" "public"."transactions_status_enum" NOT NULL DEFAULT 'pending', "expectedAmountMinor" integer NOT NULL, "paidAmountMinor" integer, "currency" character varying(3) NOT NULL, "gatewayMetadata" jsonb, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "verifiedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_a219afd8dd77ed80f5a862f1db9" PRIMARY KEY ("id"));
CREATE INDEX "idx_transactions_user" ON "transactions" ("userId", "createdAt") ;
CREATE UNIQUE INDEX "idx_transactions_gateway_ref" ON "transactions" ("gateway", "gatewayReference") ;
CREATE TYPE "public"."subscription_audit_logs_action_enum" AS ENUM('admin_grant', 'admin_extend', 'admin_revoke', 'gateway_activate', 'gateway_renew', 'user_cancel', 'user_reactivate', 'system_expire');
CREATE TABLE "subscription_audit_logs" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "subscriptionId" uuid, "action" "public"."subscription_audit_logs_action_enum" NOT NULL, "actorUserId" uuid, "note" character varying(500), "metadata" jsonb, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_a1672fbba8f29b4ff042b926abe" PRIMARY KEY ("id"));
CREATE INDEX "idx_sub_audit_user" ON "subscription_audit_logs" ("userId", "createdAt") ;
CREATE TABLE "user_game_profiles" ("userId" uuid NOT NULL, "totalPoints" integer NOT NULL DEFAULT '0', "level" integer NOT NULL DEFAULT '1', "predictionsSettled" integer NOT NULL DEFAULT '0', "predictionsCorrect" integer NOT NULL DEFAULT '0', "currentWinStreak" integer NOT NULL DEFAULT '0', "longestWinStreak" integer NOT NULL DEFAULT '0', "currentLoginStreak" integer NOT NULL DEFAULT '0', "longestLoginStreak" integer NOT NULL DEFAULT '0', "lastLoginDate" date, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_e33e0ad920b05c895191908fb70" PRIMARY KEY ("userId"));
CREATE TABLE "badges" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "code" character varying(50) NOT NULL, "name" character varying(100) NOT NULL, "description" character varying(255) NOT NULL, "icon" character varying(50) NOT NULL DEFAULT 'trophy', "unlockRule" jsonb NOT NULL, "isActive" boolean NOT NULL DEFAULT true, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_48fe47e292737e09162b08c4f7c" UNIQUE ("code"), CONSTRAINT "PK_8a651318b8de577e8e217676466" PRIMARY KEY ("id"));
CREATE TABLE "user_badges" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "badgeId" uuid NOT NULL, "unlockedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "uq_user_badges_user_badge" UNIQUE ("userId", "badgeId"), CONSTRAINT "PK_0ca139216824d745a930065706a" PRIMARY KEY ("id"));
CREATE INDEX "idx_user_badges_user" ON "user_badges" ("userId") ;
CREATE TYPE "public"."predictions_predictedoutcome_enum" AS ENUM('win', 'lose', 'void');
CREATE TYPE "public"."predictions_status_enum" AS ENUM('pending', 'correct', 'incorrect', 'void');
CREATE TABLE "predictions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "tipId" uuid NOT NULL, "predictedOutcome" "public"."predictions_predictedoutcome_enum" NOT NULL, "predictedHomeScore" smallint, "predictedAwayScore" smallint, "status" "public"."predictions_status_enum" NOT NULL DEFAULT 'pending', "pointsAwarded" integer, "settledAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "uq_predictions_user_tip" UNIQUE ("userId", "tipId"), CONSTRAINT "PK_b92c9e4db595214b289f5e28adc" PRIMARY KEY ("id"));
CREATE INDEX "idx_predictions_user_created" ON "predictions" ("userId", "createdAt") ;
CREATE INDEX "idx_predictions_tip_unsettled" ON "predictions" ("tipId") WHERE "settledAt" IS NULL;
CREATE TYPE "public"."points_ledger_entries_source_enum" AS ENUM('prediction_settled', 'daily_login', 'streak_bonus', 'badge_unlock', 'admin_adjust');
CREATE TABLE "points_ledger_entries" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "source" "public"."points_ledger_entries_source_enum" NOT NULL, "referenceId" character varying(100), "points" integer NOT NULL, "description" character varying(255), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "uq_points_ledger_idempotency" UNIQUE ("userId", "source", "referenceId"), CONSTRAINT "PK_1c232ef24c83dcb7a3a649d4e0a" PRIMARY KEY ("id"));
CREATE INDEX "idx_points_ledger_user_created" ON "points_ledger_entries" ("userId", "createdAt") ;
CREATE TYPE "public"."leaderboard_entries_period_enum" AS ENUM('all_time', 'monthly', 'weekly');
CREATE TABLE "leaderboard_entries" ("period" "public"."leaderboard_entries_period_enum" NOT NULL, "periodKey" character varying(20) NOT NULL, "userId" uuid NOT NULL, "rank" integer NOT NULL, "points" integer NOT NULL, "computedAt" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_7bd0adf890592a90862b2611462" PRIMARY KEY ("period", "periodKey", "userId"));
CREATE INDEX "idx_leaderboard_period_rank" ON "leaderboard_entries" ("period", "periodKey", "rank") ;
CREATE TYPE "public"."user_tokens_type_enum" AS ENUM('password_reset', 'email_verification');
CREATE TABLE "user_tokens" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "type" "public"."user_tokens_type_enum" NOT NULL, "tokenHash" character varying(64) NOT NULL, "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, "consumedAt" TIMESTAMP WITH TIME ZONE, "requestIp" character varying(64), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_63764db9d9aaa4af33e07b2f4bf" PRIMARY KEY ("id"));
CREATE INDEX "idx_user_tokens_expires" ON "user_tokens" ("expiresAt") ;
CREATE INDEX "idx_user_tokens_user_type" ON "user_tokens" ("userId", "type") ;
CREATE UNIQUE INDEX "idx_user_tokens_type_hash" ON "user_tokens" ("type", "tokenHash") ;
CREATE TYPE "public"."refresh_tokens_revokedreason_enum" AS ENUM('rotated', 'logout', 'logout_all', 'password_changed', 'reuse_detected', 'family_revoked', 'admin_revoked');
CREATE TABLE "refresh_tokens" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "tokenHash" character varying(64) NOT NULL, "familyId" uuid NOT NULL, "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, "revokedAt" TIMESTAMP WITH TIME ZONE, "revokedReason" "public"."refresh_tokens_revokedreason_enum", "replacedById" uuid, "userAgent" character varying(300), "ipAddress" character varying(64), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastUsedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_7d8bee0204106019488c4c50ffa" PRIMARY KEY ("id"));
CREATE INDEX "idx_refresh_tokens_expires" ON "refresh_tokens" ("expiresAt") ;
CREATE INDEX "idx_refresh_tokens_user_active" ON "refresh_tokens" ("userId", "revokedAt") ;
CREATE INDEX "idx_refresh_tokens_family" ON "refresh_tokens" ("familyId") ;
CREATE UNIQUE INDEX "idx_refresh_tokens_hash" ON "refresh_tokens" ("tokenHash") ;
ALTER TABLE "users" ADD "tokenVersion" integer NOT NULL DEFAULT '0';
ALTER TABLE "users" ADD "emailVerifiedAt" TIMESTAMP WITH TIME ZONE;
ALTER TABLE "users" ADD "failedLoginAttempts" integer NOT NULL DEFAULT '0';
ALTER TABLE "users" ADD "lockedUntil" TIMESTAMP WITH TIME ZONE;
ALTER TABLE "users" ADD "lastLoginAt" TIMESTAMP WITH TIME ZONE;
ALTER TABLE "tips" ADD "homeScore" smallint;
ALTER TABLE "tips" ADD "awayScore" smallint;
CREATE INDEX "idx_users_created_at" ON "users" ("createdAt") ;
CREATE INDEX "idx_users_vip_expiry" ON "users" ("vipExpiresAt") WHERE "isVip" = true;
CREATE INDEX "idx_tips_created_by" ON "tips" ("created_by") ;
CREATE INDEX "idx_tips_vip_status_kickoff" ON "tips" ("isVip", "status", "kickoffTime") ;
ALTER TABLE "subscriptions" ADD CONSTRAINT "FK_fbdba4e2ac694cf8c9cecf4dc84" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "subscriptions" ADD CONSTRAINT "FK_7536cba909dd7584a4640cad7d5" FOREIGN KEY ("planId") REFERENCES "plans"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "transactions" ADD CONSTRAINT "FK_6bb58f2b6e30cb51a6504599f41" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "transactions" ADD CONSTRAINT "FK_43771d706542ae6e309f3ff8bbb" FOREIGN KEY ("planId") REFERENCES "plans"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "transactions" ADD CONSTRAINT "FK_68b3182f3f5d4d5a0f41c12139b" FOREIGN KEY ("subscriptionId") REFERENCES "subscriptions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "subscription_audit_logs" ADD CONSTRAINT "FK_a6ba124092b1aead6038590b61b" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "user_game_profiles" ADD CONSTRAINT "FK_e33e0ad920b05c895191908fb70" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "user_badges" ADD CONSTRAINT "FK_7043fd1cb64ec3f5ebdb878966c" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "user_badges" ADD CONSTRAINT "FK_bd34ef334baea6f589a53438a1e" FOREIGN KEY ("badgeId") REFERENCES "badges"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "predictions" ADD CONSTRAINT "FK_cd3302a5d7d146da1e001ace2bd" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "predictions" ADD CONSTRAINT "FK_12d1cd46d896882a6e546c300ae" FOREIGN KEY ("tipId") REFERENCES "tips"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "points_ledger_entries" ADD CONSTRAINT "FK_6a8bb60d06091b23e9844783865" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "leaderboard_entries" ADD CONSTRAINT "FK_e0e0d8d4021f8b3dc45d98d67c0" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "user_tokens" ADD CONSTRAINT "FK_92ce9a299624e4c4ffd99b645b6" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "FK_610102b60fea1455310ccd299de" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
COMMIT;
