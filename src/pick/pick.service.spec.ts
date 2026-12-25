import { PicksService } from './pick.service';

describe('PicksService', () => {
  it('increments usage with one atomic upsert', async () => {
    const repo: any = { query: jest.fn().mockResolvedValue([]) };
    const service = new PicksService(repo);
    await service.incrementUsage('Over 2.5', 'Full Time Goals');
    expect(repo.query).toHaveBeenCalledTimes(1);
    const [sql, params] = repo.query.mock.calls[0];
    expect(sql).toMatch(/ON CONFLICT \(name, category\) DO UPDATE/);
    expect(params).toEqual(['Over 2.5', 'Full Time Goals']);
  });

  it('seeds common picks in one bulk insert that ignores existing rows', async () => {
    const qb: any = {
      insert: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({}),
    };
    const repo: any = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
    await new PicksService(repo).seedCommonPicks();
    expect(qb.orIgnore).toHaveBeenCalled();
    expect(qb.execute).toHaveBeenCalledTimes(1);
    expect(qb.values.mock.calls[0][0].length).toBeGreaterThan(50);
  });
});
