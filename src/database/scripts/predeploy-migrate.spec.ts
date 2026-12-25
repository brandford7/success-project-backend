import { predeployMigrate } from './predeploy-migrate';

function ds(row: { has_migrations: boolean; has_users: boolean }) {
  return {
    query: jest.fn().mockResolvedValue([row]),
    runMigrations: jest
      .fn()
      .mockResolvedValue([{ name: 'PerformanceIndexes1795400000000' }]),
  };
}

describe('predeployMigrate (release-phase job)', () => {
  it('refuses a legacy synchronize-built schema and changes nothing', async () => {
    const d = ds({ has_migrations: false, has_users: true });
    await expect(predeployMigrate(d)).resolves.toEqual({
      status: 'legacy-schema',
    });
    expect(d.runMigrations).not.toHaveBeenCalled();
  });

  it('migrates an empty database in one transaction', async () => {
    const d = ds({ has_migrations: false, has_users: false });
    const out = await predeployMigrate(d);
    expect(out).toEqual({
      status: 'migrated',
      applied: ['PerformanceIndexes1795400000000'],
    });
    expect(d.runMigrations).toHaveBeenCalledWith({ transaction: 'all' });
  });

  it('applies only pending migrations on an already-migrated database', async () => {
    const d = ds({ has_migrations: true, has_users: true });
    d.runMigrations.mockResolvedValue([]);
    await expect(predeployMigrate(d)).resolves.toEqual({
      status: 'migrated',
      applied: [],
    });
  });
});
