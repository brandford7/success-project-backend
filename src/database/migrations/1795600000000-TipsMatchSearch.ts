import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Trigram GIN index for the tips team/match search (`GET /tips?search=`).
 * Best-effort like PerformanceIndexes: skipped with a NOTICE when pg_trgm is
 * unavailable (search stays correct, just unindexed). Idempotent. Declared on
 * the entity with `synchronize: false`, so there is no schema drift.
 */
export class TipsMatchSearch1795600000000 implements MigrationInterface {
  name = 'TipsMatchSearch1795600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        BEGIN
          CREATE EXTENSION IF NOT EXISTS pg_trgm;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'pg_trgm unavailable (%): idx_tips_match_trgm skipped', SQLERRM;
        END;
        IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
          CREATE INDEX IF NOT EXISTS "idx_tips_match_trgm" ON "tips" USING gin ("match" gin_trgm_ops);
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_tips_match_trgm"`);
  }
}
