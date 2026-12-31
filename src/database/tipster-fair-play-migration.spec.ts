import type { QueryRunner } from 'typeorm';
import { TipsterFairPlay1796400000000 } from './migrations/1796400000000-TipsterFairPlay';

function runner(tips: unknown[] = []) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const q = {
    query: jest.fn((sql: string, params?: unknown[]) => {
      calls.push({ sql: sql.replace(/\s+/g, ' '), params });
      return Promise.resolve(sql.includes('SELECT id') ? tips : []);
    }),
  } as unknown as QueryRunner;
  return { q, calls };
}

describe('TipsterFairPlay migration', () => {
  it('adds the columns and swaps the duplicate index for one tip per fixture', async () => {
    const { q, calls } = runner();
    await new TipsterFairPlay1796400000000().up(q);
    const all = calls.map((c) => c.sql).join('\n');
    expect(all).toContain('ADD "fixtureKey" character varying(200)');
    expect(all).toContain('ADD "withdrawnAt" TIMESTAMP WITH TIME ZONE');
    expect(all).toContain('ADD "oddsCorrectedAt" TIMESTAMP WITH TIME ZONE');
    expect(all).toContain(
      `ADD "actor" character varying(10) NOT NULL DEFAULT 'tipster'`,
    );
    expect(all).toContain('ADD "pendingBio" character varying(400)');
    expect(all).toContain('ADD "pendingLeagues" text array');
    expect(all).toContain('DROP INDEX IF EXISTS "UQ_tips_tipster_dup"');
    expect(all).toMatch(
      /CREATE UNIQUE INDEX "UQ_tips_tipster_fixture" ON "tips" \("tipsterId", "fixtureKey", \(\("kickoffTime" AT TIME ZONE 'UTC'\)::date\)\)/,
    );
  });

  it('backfills keys; a later duplicate of the same fixture and day keeps NULL', async () => {
    const { q, calls } = runner([
      {
        id: 'a',
        tipsterId: 't1',
        match: 'Arsenal vs Chelsea',
        day: '2027-01-10',
      },
      {
        id: 'b',
        tipsterId: 't1',
        match: 'Chelsea FC v Arsenal',
        day: '2027-01-10',
      },
      {
        id: 'c',
        tipsterId: 't2',
        match: 'Chelsea v Arsenal',
        day: '2027-01-10',
      },
      {
        id: 'd',
        tipsterId: 't1',
        match: 'Arsenal vs Chelsea',
        day: '2027-03-01',
      },
    ]);
    await new TipsterFairPlay1796400000000().up(q);
    const updates = calls
      .filter((c) => c.sql.startsWith('UPDATE "tips" SET "fixtureKey"'))
      .map((c) => c.params);
    expect(updates).toEqual([
      ['arsenal | chelsea', 'a'],
      ['arsenal | chelsea', 'c'],
      ['arsenal | chelsea', 'd'],
    ]);
  });

  it('down removes everything it added and restores the old index', async () => {
    const { q, calls } = runner();
    await new TipsterFairPlay1796400000000().down(q);
    const all = calls.map((c) => c.sql).join('\n');
    expect(all).toContain('DROP INDEX IF EXISTS "UQ_tips_tipster_fixture"');
    expect(all).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "UQ_tips_tipster_dup"',
    );
    for (const col of [
      'fixtureKey',
      'withdrawnAt',
      'oddsCorrectedAt',
      'actor',
      'reason',
      'pendingBio',
      'pendingLeagues',
    ])
      expect(all).toContain(`DROP COLUMN "${col}"`);
  });
});
