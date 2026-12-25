import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 1. At most ONE live (active / past_due) subscription per user, enforced by a
 *    partial unique index. Pre-existing duplicates (possible with the earlier
 *    code under concurrent first payments) are resolved first: the row with
 *    the latest period end stays live, older live rows are marked expired.
 *
 * 2. tips.kickoffTime / createdAt / updatedAt: timestamp -> timestamptz,
 *    written as ALTER COLUMN ... TYPE ... USING (data preserved, nothing is
 *    dropped or re-added).
 *
 *    The existing wall-clock values are interpreted in the zone below. The
 *    node-postgres driver wrote JS Dates into `timestamp` columns using the
 *    *application server's* local zone, so this must be that zone. Servers
 *    normally run in UTC; if yours did not, change TIPS_LEGACY_ZONE before
 *    running (e.g. 'Africa/Accra' is UTC+0 year-round, so equivalent).
 *
 *    Each ALTER is guarded: columns that are already timestamptz (for example
 *    after a hand-edited delta migration on a legacy database) are skipped.
 *    This matters because `timestamptz AT TIME ZONE 'UTC'` would otherwise
 *    shift values by the session offset.
 */
const TIPS_LEGACY_ZONE = 'UTC';
const TIP_COLUMNS = ['kickoffTime', 'createdAt', 'updatedAt'];

export class OneLiveSubscriptionAndTipTimestamptz1794700000000 implements MigrationInterface {
  name = 'OneLiveSubscriptionAndTipTimestamptz1794700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- 1. one live subscription per user -----------------------------------
    await queryRunner.query(`
      UPDATE "subscriptions" s
         SET "status" = 'expired'
       WHERE s."status" IN ('active', 'past_due')
         AND s."id" <> (
           SELECT s2."id" FROM "subscriptions" s2
            WHERE s2."userId" = s."userId"
              AND s2."status" IN ('active', 'past_due')
            ORDER BY s2."currentPeriodEnd" DESC, s2."id"
            LIMIT 1)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_subscriptions_one_live_per_user"
      ON "subscriptions" ("userId")
      WHERE "status" IN ('active', 'past_due')
    `);

    // --- 2. tips timestamps ---------------------------------------------------
    for (const column of TIP_COLUMNS) {
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = current_schema()
               AND table_name = 'tips'
               AND column_name = '${column}'
               AND data_type = 'timestamp without time zone'
          ) THEN
            ALTER TABLE "tips"
              ALTER COLUMN "${column}" TYPE timestamptz
              USING "${column}" AT TIME ZONE '${TIPS_LEGACY_ZONE}';
          END IF;
        END $$;
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const column of TIP_COLUMNS) {
      await queryRunner.query(`
        ALTER TABLE "tips"
          ALTER COLUMN "${column}" TYPE timestamp
          USING "${column}" AT TIME ZONE '${TIPS_LEGACY_ZONE}'
      `);
    }
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_subscriptions_one_live_per_user"`,
    );
  }
}
