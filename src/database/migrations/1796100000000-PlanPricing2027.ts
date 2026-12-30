import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Data migration (decided 2026-12-30): new VIP price ladder and a Weekly plan.
 *
 *   daily      GHS 50    -> GHS 30
 *   weekly     (new)        GHS 80   (7 days; interval enum has no "week")
 *   monthly    GHS 500   -> GHS 200
 *   quarterly  GHS 1,000 -> GHS 500
 *   semiannual GHS 2,000 -> GHS 900
 *   annual     GHS 4,000 -> GHS 1,500
 *
 * Only rows still at the old default price are changed, so a price an admin
 * already edited by hand is left alone. Existing subscriptions keep what they
 * paid (each transaction stores its own amount). On an empty database the
 * plan seeder (plans-seed.service.ts) creates the plans with the new prices.
 * down() restores the old prices and deactivates (never deletes) Weekly,
 * because subscriptions may reference it.
 */
const PRICES: Array<[code: string, oldMinor: number, newMinor: number]> = [
  ['daily', 5000, 3000],
  ['monthly', 50000, 20000],
  ['quarterly', 100000, 50000],
  ['semiannual', 200000, 90000],
  ['annual', 400000, 150000],
];

export class PlanPricing20271796100000000 implements MigrationInterface {
  name = 'PlanPricing20271796100000000';

  public async up(q: QueryRunner): Promise<void> {
    for (const [code, oldMinor, newMinor] of PRICES) {
      await q.query(
        `UPDATE plans SET "priceMinor" = $1, "updatedAt" = now() WHERE code = $2 AND "priceMinor" = $3`,
        [newMinor, code, oldMinor],
      );
    }
    // Only add Weekly to a database that already has plans; an empty one is
    // filled by the seeder (which includes Weekly) on first boot.
    await q.query(
      `INSERT INTO plans (code, name, "priceMinor", currency, "interval", "intervalCount", features, "isActive", "isPopular", "graceDays")
       SELECT 'weekly', 'Weekly VIP', 8000, 'GHS', 'day', 7, $1::jsonb, true, false, 3
       WHERE EXISTS (SELECT 1 FROM plans)
       ON CONFLICT (code) DO UPDATE SET "isActive" = true`,
      [JSON.stringify(['All VIP tips for 7 days', 'Detailed match analysis'])],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const [code, oldMinor, newMinor] of PRICES) {
      await q.query(
        `UPDATE plans SET "priceMinor" = $1, "updatedAt" = now() WHERE code = $2 AND "priceMinor" = $3`,
        [oldMinor, code, newMinor],
      );
    }
    await q.query(
      `UPDATE plans SET "isActive" = false, "updatedAt" = now() WHERE code = 'weekly'`,
    );
  }
}
