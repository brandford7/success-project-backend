import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * VIP prices in more currencies (decided 2026-12-31, prices adjusted to local
 * incomes).
 *
 *  - plan_prices: one price per plan and currency. GHS rows copy the current
 *    plan prices (plans.priceMinor stays as the GHS base for older readers).
 *    NGN, KES and USD rows are added for the six standard plans, active:
 *
 *      code        USD   NGN      KES
 *      daily         2    2,000     200
 *      weekly        5    5,000     550
 *      monthly      12   12,000   1,300
 *      quarterly    30   30,000   3,300
 *      semiannual   55   55,000   6,000
 *      annual       90   90,000   9,900
 *
 *  - currency_gateways: which gateway may charge which currency. GHS is on
 *    for Paystack, Kora and crypto (exactly as before); every other pair is
 *    OFF, so the new prices are not offered until the owner confirms each
 *    currency in the gateway dashboards and switches it on in admin.
 *
 * Nothing visible changes on deploy. On an empty database the plan seeder
 * (plans-seed.service.ts) adds the same rows after it creates the plans.
 * down() drops both tables; transactions keep their own amount and currency.
 */
const CURRENCIES = ['GHS', 'NGN', 'KES', 'USD', 'ZAR', 'XOF', 'XAF'];
const GATEWAYS = ['paystack', 'kora', 'crypto'];

/** [code, USD, NGN, KES] in major units. */
const LOCAL: Array<[string, number, number, number]> = [
  ['daily', 2, 2000, 200],
  ['weekly', 5, 5000, 550],
  ['monthly', 12, 12000, 1300],
  ['quarterly', 30, 30000, 3300],
  ['semiannual', 55, 55000, 6000],
  ['annual', 90, 90000, 9900],
];

export class PlanPrices1796800000000 implements MigrationInterface {
  name = 'PlanPrices1796800000000';

  public async up(q: QueryRunner): Promise<void> {
    const list = CURRENCIES.map((c) => `'${c}'`).join(', ');
    await q.query(`
      CREATE TABLE "plan_prices" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "planId" uuid NOT NULL,
        "currency" character varying(3) NOT NULL,
        "priceMinor" integer NOT NULL,
        "isActive" boolean NOT NULL DEFAULT true,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_plan_prices" PRIMARY KEY ("id"),
        CONSTRAINT "FK_plan_prices_plan" FOREIGN KEY ("planId") REFERENCES "plans"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_plan_prices_currency" CHECK ("currency" IN (${list})),
        CONSTRAINT "CHK_plan_prices_positive" CHECK ("priceMinor" > 0)
      )`);
    await q.query(
      `CREATE UNIQUE INDEX "uq_plan_prices_plan_currency" ON "plan_prices" ("planId", "currency")`,
    );
    await q.query(`
      CREATE TABLE "currency_gateways" (
        "currency" character varying(3) NOT NULL,
        "gateway" character varying(16) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_currency_gateways" PRIMARY KEY ("currency", "gateway"),
        CONSTRAINT "CHK_currency_gateways_currency" CHECK ("currency" IN (${list})),
        CONSTRAINT "CHK_currency_gateways_gateway" CHECK ("gateway" IN ('paystack', 'kora', 'crypto'))
      )`);

    // GHS rows: the current plan prices (admin grant plans are priced 0 and skipped).
    await q.query(
      `INSERT INTO plan_prices ("planId", currency, "priceMinor", "isActive")
       SELECT id, 'GHS', "priceMinor", true FROM plans
       WHERE currency = 'GHS' AND "priceMinor" > 0
       ON CONFLICT ("planId", currency) DO NOTHING`,
    );
    for (const [code, usd, ngn, kes] of LOCAL) {
      for (const [currency, major] of [
        ['USD', usd],
        ['NGN', ngn],
        ['KES', kes],
      ] as const) {
        await q.query(
          `INSERT INTO plan_prices ("planId", currency, "priceMinor", "isActive")
           SELECT id, $1, $2, true FROM plans WHERE code = $3
           ON CONFLICT ("planId", currency) DO NOTHING`,
          [currency, major * 100, code],
        );
      }
    }

    for (const currency of CURRENCIES) {
      for (const gateway of GATEWAYS) {
        await q.query(
          `INSERT INTO currency_gateways (currency, gateway, enabled) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [currency, gateway, currency === 'GHS'],
        );
      }
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "currency_gateways"`);
    await q.query(`DROP TABLE IF EXISTS "plan_prices"`);
  }
}
