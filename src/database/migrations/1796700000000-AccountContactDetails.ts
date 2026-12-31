import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets users add an email or a phone number from their profile.
 *
 *  - users.pendingEmail: an email waiting for its verification link. The
 *    sign-in `email` only changes once the link is clicked.
 *  - users.contactPhone: a phone number added from the profile, in E.164.
 *    NOT unique and not a sign-in identifier: it is not verified, so it must
 *    not reserve the number.
 *  - users.contactPhoneVerifiedAt: for the later WhatsApp code step.
 *
 * `email` and `phoneNumber` stay unique and remain the sign-in identifiers.
 * Purely additive and nullable, so it is safe on a live table.
 */
export class AccountContactDetails1796200000000 implements MigrationInterface {
  name = 'AccountContactDetails1796200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "pendingEmail" character varying NULL`,
    );
    await q.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "contactPhone" character varying NULL`,
    );
    await q.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "contactPhoneVerifiedAt" TIMESTAMP WITH TIME ZONE NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "contactPhoneVerifiedAt"`,
    );
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "contactPhone"`);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "pendingEmail"`);
  }
}
