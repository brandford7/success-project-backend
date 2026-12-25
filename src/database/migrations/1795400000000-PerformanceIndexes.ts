import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes found missing by the scale test (see BACKEND_CHANGES.md,
 * "Performance at scale"). All additive; no data is touched.
 *
 *  - idx_subscriptions_expired_grace  partial index for the "VIP expired"
 *    push-retry scan (72 ms seq scan -> index range scan at 29k rows).
 *  - idx_points_ledger_created        weekly / monthly leaderboard rebuilds
 *    aggregate a recent createdAt window of the ledger.
 *  - trigram GIN indexes on tips.league, users.email, users.phoneNumber for the
 *    ILIKE '%term%' filters (league filter on the public feed, admin user
 *    search). These need the `pg_trgm` extension. Managed Postgres may not let
 *    the migration user create extensions, so that step is best-effort: when
 *    the extension is unavailable the trigram indexes are skipped (queries stay
 *    correct, just unindexed) and a NOTICE is raised.
 *
 * The trigram indexes are declared on the entities with `synchronize: false`
 * so `migration:generate` neither drops nor re-creates them (no schema drift).
 */
export class PerformanceIndexes1795400000000 implements MigrationInterface {
  name = 'PerformanceIndexes1795400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_subscriptions_expired_grace" ON "subscriptions" ("graceEndsAt") WHERE status = 'expired'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_points_ledger_created" ON "points_ledger_entries" ("createdAt") `,
    );

    await queryRunner.query(`
      DO $$
      BEGIN
        BEGIN
          CREATE EXTENSION IF NOT EXISTS pg_trgm;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'pg_trgm unavailable (%): trigram indexes skipped', SQLERRM;
        END;
        IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
          CREATE INDEX IF NOT EXISTS "idx_tips_league_trgm" ON "tips" USING gin ("league" gin_trgm_ops);
          CREATE INDEX IF NOT EXISTS "idx_users_email_trgm" ON "users" USING gin ("email" gin_trgm_ops);
          CREATE INDEX IF NOT EXISTS "idx_users_phone_trgm" ON "users" USING gin ("phoneNumber" gin_trgm_ops);
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_users_phone_trgm"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_users_email_trgm"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_tips_league_trgm"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."idx_points_ledger_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."idx_subscriptions_expired_grace"`,
    );
    // pg_trgm itself is left installed (other objects may depend on it).
  }
}
