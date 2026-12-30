import type { QueryRunner } from 'typeorm';
import { PlanPricing20271796100000000 } from './migrations/1796100000000-PlanPricing2027';
import { Plan, PlanInterval } from '../subscriptions/entities/plan.entity';

function runner() {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const q = {
    query: jest.fn((sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return Promise.resolve([]);
    }),
  } as unknown as QueryRunner;
  return { q, calls };
}

describe('PlanPricing2027 migration', () => {
  it('moves each plan from its old default price to the new one, only if unchanged', async () => {
    const { q, calls } = runner();
    await new PlanPricing20271796100000000().up(q);
    const updates = calls
      .filter((c) => c.sql.startsWith('UPDATE plans SET "priceMinor"'))
      .map((c) => c.params);
    expect(updates).toEqual([
      [3000, 'daily', 5000],
      [20000, 'monthly', 50000],
      [50000, 'quarterly', 100000],
      [90000, 'semiannual', 200000],
      [150000, 'annual', 400000],
    ]);
    for (const c of calls.filter((x) => x.sql.startsWith('UPDATE plans'))) {
      expect(c.sql).toContain('AND "priceMinor" = $3');
    }
  });

  it('adds Weekly as 7 days at GHS 80, only when plans already exist', async () => {
    const { q, calls } = runner();
    await new PlanPricing20271796100000000().up(q);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO plans'));
    expect(insert?.sql).toContain(
      `'weekly', 'Weekly VIP', 8000, 'GHS', 'day', 7`,
    );
    expect(insert?.sql).toContain('WHERE EXISTS (SELECT 1 FROM plans)');
    expect(insert?.sql).toContain('ON CONFLICT (code)');
  });

  it('down restores old prices and deactivates (does not delete) Weekly', async () => {
    const { q, calls } = runner();
    await new PlanPricing20271796100000000().down(q);
    expect(calls.some((c) => /DELETE/i.test(c.sql))).toBe(false);
    expect(calls[calls.length - 1]?.sql).toContain(`"isActive" = false`);
    expect(calls[0].params).toEqual([5000, 'daily', 3000]);
  });

  it('a 7-day plan covers 7 days', () => {
    const p = Object.assign(new Plan(), {
      interval: PlanInterval.DAY,
      intervalCount: 7,
    });
    expect(p.durationDays()).toBe(7);
  });
});
