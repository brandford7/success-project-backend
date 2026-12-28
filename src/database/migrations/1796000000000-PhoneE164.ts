import { MigrationInterface, QueryRunner } from 'typeorm';
import { legacyPhoneToE164 } from '../../common/phone';

/**
 * Data migration: convert users' phone numbers stored in the old sign-up
 * formats (Ghana/Nigeria only: "0241234567", "233241234567",
 * "08031234567", "+233 24 123 4567") to E.164 ("+233241234567"), so the
 * same number can no longer open a second account in international form.
 *
 *  - Rows already in E.164, or in a format that cannot be converted safely,
 *    are left exactly as they are.
 *  - If the converted number already belongs to another account (the same
 *    person signed up twice), neither row is changed; the user ids are
 *    logged (never the numbers) so an admin can merge or remove one.
 *  - Idempotent, and reversible: originals are kept in
 *    phone_e164_backup_users (first value wins); down() restores them.
 */
export class PhoneE1641796000000000 implements MigrationInterface {
  name = 'PhoneE1641796000000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE IF NOT EXISTS "phone_e164_backup_users" ("userId" uuid PRIMARY KEY, "phoneNumber" character varying NOT NULL)`,
    );

    const rows = (await q.query(
      `SELECT id, "phoneNumber" FROM users WHERE "phoneNumber" IS NOT NULL`,
    )) as Array<{ id: string; phoneNumber: string }>;

    const taken = new Map<string, string>(); // number -> user id
    for (const r of rows) taken.set(r.phoneNumber, r.id);

    let converted = 0;
    const conflicts: string[] = [];
    let unconvertible = 0;

    for (const r of rows) {
      const target = legacyPhoneToE164(r.phoneNumber);
      if (!target) {
        unconvertible++;
        continue;
      }
      if (target === r.phoneNumber) continue;
      const owner = taken.get(target);
      if (owner && owner !== r.id) {
        conflicts.push(`${r.id} (same number as ${owner})`);
        continue;
      }
      await q.query(
        `INSERT INTO "phone_e164_backup_users" ("userId", "phoneNumber") VALUES ($1, $2) ON CONFLICT ("userId") DO NOTHING`,
        [r.id, r.phoneNumber],
      );
      await q.query(`UPDATE users SET "phoneNumber" = $1 WHERE id = $2`, [
        target,
        r.id,
      ]);
      taken.delete(r.phoneNumber);
      taken.set(target, r.id);
      converted++;
    }

    console.log(
      `[PhoneE164] converted ${converted} phone number(s); ${unconvertible} left as is (unrecognised format); ${conflicts.length} duplicate(s) left for an admin.`,
    );
    for (const c of conflicts) {
      console.log(`[PhoneE164] duplicate account: user ${c}`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE users u SET "phoneNumber" = b."phoneNumber" FROM "phone_e164_backup_users" b WHERE b."userId" = u.id`,
    );
    await q.query(`DROP TABLE IF EXISTS "phone_e164_backup_users"`);
  }
}
