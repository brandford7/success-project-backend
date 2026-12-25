/**
 * Release-phase migration runner (DigitalOcean App Platform PRE_DEPLOY job,
 * or `npm run migration:deploy` on a Droplet). Runs from the compiled image:
 *
 *   node dist/database/scripts/predeploy-migrate.js
 *
 * Safe by construction:
 *  - Fresh / already-migrated database: applies pending migrations in ONE
 *    transaction (all or nothing) and exits 0.
 *  - LEGACY database (tables created by the old `synchronize`, no
 *    `typeorm_migrations` table): refuses to touch it and exits 3, which fails
 *    the job, so App Platform keeps the previous release running. Running
 *    `InitialSchema` there would fail half-way at best. The one-time cutover
 *    is manual: BACKEND_CHANGES.md section 5 ("EXISTING database").
 */
import 'reflect-metadata';
import type { DataSource } from 'typeorm';

export type PredeployOutcome =
  | { status: 'legacy-schema' }
  | { status: 'migrated'; applied: string[] };

export const LEGACY_EXIT_CODE = 3;

export async function predeployMigrate(
  ds: Pick<DataSource, 'query' | 'runMigrations'>,
): Promise<PredeployOutcome> {
  const [row] = await ds.query<
    Array<{ has_migrations: boolean; has_users: boolean }>
  >(
    `SELECT to_regclass('public.typeorm_migrations') IS NOT NULL AS has_migrations,
            to_regclass('public.users') IS NOT NULL AS has_users`,
  );
  if (row?.has_users && !row.has_migrations) {
    return { status: 'legacy-schema' };
  }
  const applied = await ds.runMigrations({ transaction: 'all' });
  return { status: 'migrated', applied: applied.map((m) => m.name) };
}

async function main(): Promise<void> {
  // Imported lazily so the unit test can load this file without env/DB.
  const { default: dataSource } = await import('../data-source');
  await dataSource.initialize();
  try {
    const outcome = await predeployMigrate(dataSource);
    if (outcome.status === 'legacy-schema') {
      console.error(
        'REFUSING TO MIGRATE: this database has application tables but no ' +
          '"typeorm_migrations" table (legacy schema built by synchronize). ' +
          'Nothing was changed. Do the one-time manual cutover in ' +
          'BACKEND_CHANGES.md section 5 ("EXISTING database"), then redeploy.',
      );
      process.exitCode = LEGACY_EXIT_CODE;
      return;
    }
    console.log(
      outcome.applied.length
        ? `Applied ${outcome.applied.length} migration(s): ${outcome.applied.join(', ')}`
        : 'No pending migrations.',
    );
  } finally {
    await dataSource.destroy();
  }
}

if (require.main === module) {
  main().catch((e: unknown) => {
    // Message only: never print connection strings or stacks with secrets.
    console.error(
      'Migration failed:',
      e instanceof Error ? e.message : String(e),
    );
    process.exit(1);
  });
}
