import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Partner promotions (bookmaker affiliates and ad placements):
 *  - promo_partners:    partners, their offer, logo bytes, targeting and dates
 *  - promo_clicks:      one row per affiliate click (hashed visitor, no raw IP;
 *                       firstOfDay marks the visitor's first click per partner/day)
 *  - promo_daily_stats: views / clicks per (partner, placement, UTC day)
 *  - promo_settings:    single row (list-row switch, VIP-hidden placements)
 * Purely additive; down() drops the four tables.
 */
export class Promotions1795900000000 implements MigrationInterface {
  name = 'Promotions1795900000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE "promo_partners" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "name" character varying(60) NOT NULL,
        "slug" character varying(40) NOT NULL,
        "logo" bytea,
        "logoHash" character varying(64),
        "logoMime" character varying(20),
        "logoWidth" integer,
        "logoHeight" integer,
        "logoBytes" integer,
        "affiliateUrl" character varying(2048) NOT NULL,
        "promoCode" character varying(30),
        "bonusHeadline" character varying(80),
        "bonusTerms" character varying(200),
        "paymentMethods" text array NOT NULL DEFAULT '{}',
        "countries" text array NOT NULL DEFAULT '{}',
        "placements" text array NOT NULL DEFAULT '{}',
        "weight" integer NOT NULL DEFAULT '10',
        "active" boolean NOT NULL DEFAULT true,
        "startsAt" TIMESTAMP WITH TIME ZONE,
        "endsAt" TIMESTAMP WITH TIME ZONE,
        "sortOrder" integer NOT NULL DEFAULT '0',
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_promo_partners_slug" UNIQUE ("slug"),
        CONSTRAINT "PK_promo_partners_id" PRIMARY KEY ("id")
      )`,
    );
    await q.query(
      `CREATE TABLE "promo_clicks" (
        "id" BIGSERIAL NOT NULL,
        "partnerId" uuid NOT NULL,
        "placement" character varying(20) NOT NULL,
        "tipId" uuid,
        "country" character varying(2),
        "visitorHash" character varying(64) NOT NULL,
        "firstOfDay" boolean NOT NULL DEFAULT false,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_promo_clicks_id" PRIMARY KEY ("id")
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_promo_clicks_partner_created" ON "promo_clicks" ("partnerId", "createdAt")`,
    );
    // One "first click" per (partner, daily visitor hash): unique-click counting.
    await q.query(
      `CREATE UNIQUE INDEX "UQ_promo_clicks_first" ON "promo_clicks" ("partnerId", "visitorHash") WHERE "firstOfDay"`,
    );
    await q.query(
      `ALTER TABLE "promo_clicks" ADD CONSTRAINT "FK_promo_clicks_partner" FOREIGN KEY ("partnerId") REFERENCES "promo_partners"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await q.query(
      `CREATE TABLE "promo_daily_stats" (
        "partnerId" uuid NOT NULL,
        "placement" character varying(20) NOT NULL,
        "day" date NOT NULL,
        "views" integer NOT NULL DEFAULT '0',
        "clicks" integer NOT NULL DEFAULT '0',
        "uniqueClicks" integer NOT NULL DEFAULT '0',
        CONSTRAINT "PK_promo_daily_stats" PRIMARY KEY ("partnerId", "placement", "day")
      )`,
    );
    await q.query(
      `CREATE INDEX "IDX_promo_daily_stats_day" ON "promo_daily_stats" ("day")`,
    );
    await q.query(
      `ALTER TABLE "promo_daily_stats" ADD CONSTRAINT "FK_promo_daily_stats_partner" FOREIGN KEY ("partnerId") REFERENCES "promo_partners"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await q.query(
      `CREATE TABLE "promo_settings" (
        "id" smallint NOT NULL DEFAULT '1',
        "listRowEnabled" boolean NOT NULL DEFAULT false,
        "vipHidePlacements" text array NOT NULL DEFAULT '{home,dashboard,list_row}',
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "CHK_promo_settings_singleton" CHECK ("id" = 1),
        CONSTRAINT "PK_promo_settings_id" PRIMARY KEY ("id")
      )`,
    );
    await q.query(
      `INSERT INTO "promo_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "promo_settings"`);
    await q.query(`DROP TABLE IF EXISTS "promo_daily_stats"`);
    await q.query(`DROP TABLE IF EXISTS "promo_clicks"`);
    await q.query(`DROP TABLE IF EXISTS "promo_partners"`);
  }
}
