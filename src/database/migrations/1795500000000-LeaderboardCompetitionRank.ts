import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Leaderboard ties: adds `competitionRank` (standard competition ranking,
 * "1, 2, =3, =3, 5") next to the existing `rank`, which stays the unique,
 * deterministic display position used for pagination. Backfilled here so the
 * API is correct before the next 5-minute rebuild. Additive and idempotent.
 */
export class LeaderboardCompetitionRank1795500000000 implements MigrationInterface {
  name = 'LeaderboardCompetitionRank1795500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "leaderboard_entries" ADD COLUMN IF NOT EXISTS "competitionRank" integer`,
    );
    await queryRunner.query(`
      UPDATE "leaderboard_entries" e
         SET "competitionRank" = r.cr
        FROM (SELECT period, "periodKey", "userId",
                     RANK() OVER (PARTITION BY period, "periodKey" ORDER BY points DESC)::int AS cr
                FROM "leaderboard_entries") r
       WHERE r.period = e.period AND r."periodKey" = e."periodKey" AND r."userId" = e."userId"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "leaderboard_entries" DROP COLUMN IF EXISTS "competitionRank"`,
    );
  }
}
