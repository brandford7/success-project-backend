import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Booking codes and the sign-up reward (plan "turn bookmaker offer views into
 * sign-ups"):
 *  - booking_codes: a bookmaker booking code that loads some of our tips into
 *    the bet slip; shown until validUntil (default: earliest kickoff).
 *  - reward_claims: "sign up through our link, get 7 VIP days" claims, one
 *    row per member request, reviewed by hand in admin.
 *      one approved claim per (user, partner), one pending claim per user,
 *      and an account ID once per partner unless the claim was rejected.
 *    The partner FK is RESTRICT so the review history is never lost with a
 *    deleted partner (the admin switches the partner off instead).
 * Purely additive; down() drops both tables.
 */
export class BookingCodesAndRewards1796900000000 implements MigrationInterface {
  name = 'BookingCodesAndRewards1796900000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE "booking_codes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "partnerId" uuid NOT NULL,
        "code" character varying(40) NOT NULL,
        "label" character varying(80) NOT NULL,
        "tipIds" uuid array NOT NULL,
        "totalOdds" numeric(10,2),
        "validUntil" TIMESTAMP WITH TIME ZONE NOT NULL,
        "isVip" boolean NOT NULL DEFAULT false,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_booking_codes_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_booking_codes_partner" FOREIGN KEY ("partnerId") REFERENCES "promo_partners"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_booking_codes_valid_until" ON "booking_codes" ("validUntil")`,
    );

    await q.query(
      `CREATE TABLE "reward_claims" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "userId" uuid NOT NULL,
        "partnerId" uuid NOT NULL,
        "accountId" character varying(40) NOT NULL,
        "note" character varying(300),
        "status" character varying(10) NOT NULL DEFAULT 'pending',
        "reviewedBy" uuid,
        "reviewedAt" TIMESTAMP WITH TIME ZONE,
        "reviewNote" character varying(300),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_reward_claims_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_reward_claims_status" CHECK ("status" IN ('pending', 'approved', 'rejected')),
        CONSTRAINT "FK_reward_claims_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "FK_reward_claims_partner" FOREIGN KEY ("partnerId") REFERENCES "promo_partners"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
        CONSTRAINT "FK_reward_claims_reviewer" FOREIGN KEY ("reviewedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_reward_claims_status_created" ON "reward_claims" ("status", "createdAt")`,
    );
    await q.query(
      `CREATE INDEX "IDX_reward_claims_user" ON "reward_claims" ("userId")`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "UQ_reward_claims_user_partner_approved" ON "reward_claims" ("userId", "partnerId") WHERE "status" = 'approved'`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "UQ_reward_claims_user_pending" ON "reward_claims" ("userId") WHERE "status" = 'pending'`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "UQ_reward_claims_partner_account" ON "reward_claims" ("partnerId", "accountId") WHERE "status" <> 'rejected'`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "reward_claims"`);
    await q.query(`DROP TABLE IF EXISTS "booking_codes"`);
  }
}
