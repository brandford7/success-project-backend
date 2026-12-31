import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tipster QA round 4: which admin made a change. tipster_tip_edits.adminId
 * (odds corrections, hidden reasoning, strikes) and
 * tipster_profile_edits.adminId (name, bio and league decisions). Shown in
 * the admin drawer only. Null for the tipster's own changes and for rows
 * written before this migration. An admin account deleted later leaves NULL.
 */
export class TipsterAdminActor1796600000000 implements MigrationInterface {
  name = 'TipsterAdminActor1796600000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "tipster_tip_edits" ADD "adminId" uuid`);
    await q.query(
      `ALTER TABLE "tipster_tip_edits" ADD CONSTRAINT "FK_tipster_tip_edits_admin" FOREIGN KEY ("adminId") REFERENCES "users"("id") ON DELETE SET NULL`,
    );
    await q.query(`ALTER TABLE "tipster_profile_edits" ADD "adminId" uuid`);
    await q.query(
      `ALTER TABLE "tipster_profile_edits" ADD CONSTRAINT "FK_tipster_profile_edits_admin" FOREIGN KEY ("adminId") REFERENCES "users"("id") ON DELETE SET NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "tipster_profile_edits" DROP CONSTRAINT "FK_tipster_profile_edits_admin"`,
    );
    await q.query(`ALTER TABLE "tipster_profile_edits" DROP COLUMN "adminId"`);
    await q.query(
      `ALTER TABLE "tipster_tip_edits" DROP CONSTRAINT "FK_tipster_tip_edits_admin"`,
    );
    await q.query(`ALTER TABLE "tipster_tip_edits" DROP COLUMN "adminId"`);
  }
}
