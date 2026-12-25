import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fast tip posting: scheduled publishing (`tips.publishAt`, NULL = published
 * now) with a partial index for the release check, and `admin_bulk_requests`
 * for bulk-create idempotency. Additive and idempotent.
 */
export class FastTipPosting1795700000000 implements MigrationInterface {
  name = 'FastTipPosting1795700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tips" ADD COLUMN IF NOT EXISTS "publishAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_tips_publish_at" ON "tips" ("publishAt") WHERE "publishAt" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "admin_bulk_requests" ("key" character varying(100) NOT NULL, "actorId" uuid NOT NULL, "kind" character varying(20) NOT NULL, "result" jsonb, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_admin_bulk_requests_key" PRIMARY KEY ("key"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "admin_bulk_requests"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_tips_publish_at"`);
    await queryRunner.query(
      `ALTER TABLE "tips" DROP COLUMN IF EXISTS "publishAt"`,
    );
  }
}
