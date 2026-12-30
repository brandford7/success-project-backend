import type { QueryRunner } from 'typeorm';
import { TipsterProfiles1796200000000 } from './migrations/1796200000000-TipsterProfiles';

function runner() {
  const calls: string[] = [];
  const q = {
    query: jest.fn((sql: string) => {
      calls.push(sql.replace(/\s+/g, ' '));
      return Promise.resolve([]);
    }),
  } as unknown as QueryRunner;
  return { q, calls };
}

describe('TipsterProfiles migration', () => {
  it('creates the profiles table with the status enum, unique user and handle', async () => {
    const { q, calls } = runner();
    await new TipsterProfiles1796200000000().up(q);
    const all = calls.join('\n');
    expect(all).toContain(
      `CREATE TYPE "tipster_profiles_status_enum" AS ENUM ('pending', 'active', 'rejected', 'suspended')`,
    );
    expect(all).toContain(
      'CONSTRAINT "UQ_tipster_profiles_user" UNIQUE ("userId")',
    );
    expect(all).toContain(
      'CONSTRAINT "UQ_tipster_profiles_handle" UNIQUE ("handle")',
    );
    expect(all).toContain(`CHECK ("handle" ~ '^[a-z0-9_-]{3,24}$')`);
    expect(all).toMatch(/FK_tipster_profiles_user.*ON DELETE CASCADE/);
    expect(all).toContain('"paidApprovedAt" TIMESTAMP WITH TIME ZONE');
  });

  it('adds a nullable tips.tipsterId (existing tips stay house tips) that cascades', async () => {
    const { q, calls } = runner();
    await new TipsterProfiles1796200000000().up(q);
    expect(calls).toContain('ALTER TABLE "tips" ADD "tipsterId" uuid');
    expect(calls.some((c) => c.includes('UPDATE "tips"'))).toBe(false);
    expect(calls.find((c) => c.includes('FK_tips_tipster'))).toContain(
      'ON DELETE CASCADE',
    );
    expect(calls.find((c) => c.includes('CHK_tips_tipster_free'))).toContain(
      `"tipsterId" IS NULL OR "isVip" = false`,
    );
    expect(calls.find((c) => c.includes('UQ_tips_tipster_dup'))).toContain(
      'WHERE "tipsterId" IS NOT NULL',
    );
  });

  it('seeds the tipster role idempotently', async () => {
    const { q, calls } = runner();
    await new TipsterProfiles1796200000000().up(q);
    expect(calls[calls.length - 1]).toContain(
      `INSERT INTO "roles" ("name", "description") VALUES ('tipster'`,
    );
    expect(calls[calls.length - 1]).toContain(
      'ON CONFLICT ("name") DO NOTHING',
    );
  });

  it('down removes tipster tips before the column, then the table and type', async () => {
    const { q, calls } = runner();
    await new TipsterProfiles1796200000000().down(q);
    const idx = (s: string) => calls.findIndex((c) => c.includes(s));
    expect(
      idx('DELETE FROM "tips" WHERE "tipsterId" IS NOT NULL'),
    ).toBeGreaterThan(-1);
    expect(idx('DELETE FROM "tips"')).toBeLessThan(
      idx('DROP COLUMN IF EXISTS "tipsterId"'),
    );
    expect(idx('DROP TABLE IF EXISTS "tipster_profiles"')).toBeLessThan(
      idx('DROP TYPE IF EXISTS "tipster_profiles_status_enum"'),
    );
    expect(
      calls.some((c) =>
        /DELETE FROM "tips"(?! WHERE "tipsterId" IS NOT NULL)/.test(c),
      ),
    ).toBe(false);
  });
});
