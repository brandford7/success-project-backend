import { PlanPrices1796800000000 } from './migrations/1796800000000-PlanPrices';

/** Records every query the migration sends. */
function runner() {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  return {
    calls,
    q: {
      query: jest.fn((sql: string, params?: unknown[]) => {
        calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
        return Promise.resolve();
      }),
    },
  };
}

describe('PlanPrices1796800000000', () => {
  it('creates both tables with the currency list and a positive-price check', async () => {
    const { q, calls } = runner();
    await new PlanPrices1796800000000().up(q as never);
    const create = calls.find((c) =>
      c.sql.startsWith('CREATE TABLE "plan_prices"'),
    )!.sql;
    expect(create).toContain(
      `CHECK ("currency" IN ('GHS', 'NGN', 'KES', 'USD', 'ZAR', 'XOF', 'XAF'))`,
    );
    expect(create).toContain('CHECK ("priceMinor" > 0)');
    expect(create).toContain('ON DELETE CASCADE');
    expect(
      calls.some((c) =>
        c.sql.startsWith('CREATE UNIQUE INDEX "uq_plan_prices_plan_currency"'),
      ),
    ).toBe(true);
    expect(
      calls.some((c) => c.sql.startsWith('CREATE TABLE "currency_gateways"')),
    ).toBe(true);
  });

  it('copies GHS from the current plan prices (skipping 0-priced admin plans)', async () => {
    const { q, calls } = runner();
    await new PlanPrices1796800000000().up(q as never);
    const ghs = calls.find((c) =>
      c.sql.includes('SELECT id, \'GHS\', "priceMinor"'),
    )!;
    expect(ghs.sql).toContain(`WHERE currency = 'GHS' AND "priceMinor" > 0`);
  });

  it('seeds the NGN, KES and USD launch prices in minor units', async () => {
    const { q, calls } = runner();
    await new PlanPrices1796800000000().up(q as never);
    const seeded = calls
      .filter((c) =>
        c.sql.includes('SELECT id, $1, $2, true FROM plans WHERE code = $3'),
      )
      .map((c) => c.params);
    expect(seeded).toHaveLength(18);
    const price = (code: string, cur: string) =>
      seeded.find((p) => p?.[2] === code && p?.[0] === cur)?.[1];
    expect(price('daily', 'USD')).toBe(200);
    expect(price('monthly', 'NGN')).toBe(1_200_000);
    expect(price('weekly', 'KES')).toBe(55_000);
    expect(price('annual', 'KES')).toBe(990_000);
    expect(price('semiannual', 'USD')).toBe(5_500);
  });

  it('switches on GHS for every gateway and leaves every other pair off', async () => {
    const { q, calls } = runner();
    await new PlanPrices1796800000000().up(q as never);
    const pairs = calls
      .filter((c) => c.sql.startsWith('INSERT INTO currency_gateways'))
      .map((c) => c.params as [string, string, boolean]);
    expect(pairs).toHaveLength(21);
    expect(pairs.filter(([, , on]) => on)).toEqual([
      ['GHS', 'paystack', true],
      ['GHS', 'kora', true],
      ['GHS', 'crypto', true],
    ]);
  });

  it('down() drops both tables', async () => {
    const { q, calls } = runner();
    await new PlanPrices1796800000000().down(q as never);
    expect(calls.map((c) => c.sql)).toEqual([
      'DROP TABLE IF EXISTS "currency_gateways"',
      'DROP TABLE IF EXISTS "plan_prices"',
    ]);
  });
});
