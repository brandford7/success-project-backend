import { BookingCodesAndRewards1796900000000 } from './migrations/1796900000000-BookingCodesAndRewards';

function runner() {
  const calls: string[] = [];
  return {
    calls,
    q: {
      query: jest.fn((sql: string) => {
        calls.push(sql.replace(/\s+/g, ' ').trim());
        return Promise.resolve();
      }),
    },
  };
}

describe('BookingCodesAndRewards1796900000000', () => {
  it('is named after its timestamp (after PlanPrices)', () => {
    const m = new BookingCodesAndRewards1796900000000();
    expect(m.name).toBe('BookingCodesAndRewards1796900000000');
  });

  it('creates both tables with the reward limits as partial unique indexes', async () => {
    const { q, calls } = runner();
    await new BookingCodesAndRewards1796900000000().up(q as never);
    expect(
      calls.some((c) => c.startsWith('CREATE TABLE "booking_codes"')),
    ).toBe(true);
    const claims = calls.find((c) =>
      c.startsWith('CREATE TABLE "reward_claims"'),
    )!;
    expect(claims).toContain(
      `CHECK ("status" IN ('pending', 'approved', 'rejected'))`,
    );
    expect(claims).toContain(
      'REFERENCES "promo_partners"("id") ON DELETE RESTRICT',
    );
    expect(calls).toEqual(
      expect.arrayContaining([
        `CREATE UNIQUE INDEX "UQ_reward_claims_user_partner_approved" ON "reward_claims" ("userId", "partnerId") WHERE "status" = 'approved'`,
        `CREATE UNIQUE INDEX "UQ_reward_claims_user_pending" ON "reward_claims" ("userId") WHERE "status" = 'pending'`,
        `CREATE UNIQUE INDEX "UQ_reward_claims_partner_account" ON "reward_claims" ("partnerId", "accountId") WHERE "status" <> 'rejected'`,
      ]),
    );
  });

  it('down drops both tables', async () => {
    const { q, calls } = runner();
    await new BookingCodesAndRewards1796900000000().down(q as never);
    expect(calls).toEqual([
      'DROP TABLE IF EXISTS "reward_claims"',
      'DROP TABLE IF EXISTS "booking_codes"',
    ]);
  });
});
