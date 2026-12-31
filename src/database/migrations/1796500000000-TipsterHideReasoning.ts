import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tipster QA round 3: tips.reasoningHiddenAt, set when an admin hides the
 * reasoning of a tipster tip (logged in tipster_tip_edits; the public sees
 * "Reasoning hidden by admin").
 *
 * Rolling back is refused while any reasoning is hidden: dropping the column
 * would show that reasoning to the public again.
 */
export class TipsterHideReasoning1796500000000 implements MigrationInterface {
  name = 'TipsterHideReasoning1796500000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "tips" ADD "reasoningHiddenAt" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    const [{ n }] = (await q.query(
      `SELECT count(*)::int AS n FROM "tips" WHERE "reasoningHiddenAt" IS NOT NULL`,
    )) as Array<{ n: number }>;
    if (n > 0)
      throw new Error(
        `TipsterHideReasoning rollback refused: ${n} tip(s) have reasoning hidden by an admin, which would be shown again. Clear that reasoning first if the rollback is really needed.`,
      );
    await q.query(`ALTER TABLE "tips" DROP COLUMN "reasoningHiddenAt"`);
  }
}
