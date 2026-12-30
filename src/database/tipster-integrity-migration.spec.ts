import type { QueryRunner } from 'typeorm';
import { TipsterIntegrity1796300000000 } from './migrations/1796300000000-TipsterIntegrity';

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

describe('TipsterIntegrity migration', () => {
  it('adds strike and pending-name columns and the three log tables', async () => {
    const { q, calls } = runner();
    await new TipsterIntegrity1796300000000().up(q);
    const all = calls.join('\n');
    expect(all).toContain('ADD "pendingDisplayName" character varying(40)');
    expect(all).toContain('ADD "strikes" integer NOT NULL DEFAULT 0');
    expect(all).toContain('CREATE TABLE "tipster_tip_edits"');
    expect(all).toContain('"changes" jsonb NOT NULL');
    expect(all).toContain('CREATE TABLE "tipster_profile_edits"');
    expect(all).toContain(
      'CONSTRAINT "PK_tipster_daily_posts" PRIMARY KEY ("tipsterId", "day")',
    );
    expect(all).toMatch(/FK_tipster_tip_edits_tip.*ON DELETE CASCADE/);
    // the daily counter is backfilled from existing tipster tips
    expect(all).toMatch(/INSERT INTO "tipster_daily_posts".*FROM "tips"/);
  });

  it('down drops everything it added', async () => {
    const { q, calls } = runner();
    await new TipsterIntegrity1796300000000().down(q);
    const all = calls.join('\n');
    for (const t of [
      'tipster_daily_posts',
      'tipster_profile_edits',
      'tipster_tip_edits',
    ])
      expect(all).toContain(`DROP TABLE "${t}"`);
    expect(all).toContain('DROP COLUMN "strikes"');
    expect(all).toContain('DROP COLUMN "pendingDisplayName"');
  });
});
