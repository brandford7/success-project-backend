import { LeaguesService } from './league.service';

describe('LeaguesService', () => {
  it('increments usage with a single atomic upsert (no read-modify-write race)', async () => {
    const repo: any = { query: jest.fn().mockResolvedValue([]) };
    const service = new LeaguesService(repo);
    await service.incrementUsage('Premier League', 'England');
    expect(repo.query).toHaveBeenCalledTimes(1);
    const [sql, params] = repo.query.mock.calls[0];
    expect(sql).toMatch(/ON CONFLICT \(country, name\) DO UPDATE/);
    expect(sql).toMatch(/"usageCount" = leagues\."usageCount" \+ 1/);
    expect(params).toEqual(['Premier League', 'England']);
  });

  it('escapes LIKE wildcards in search input so they match literally', async () => {
    const repo: any = { find: jest.fn().mockResolvedValue([]) };
    const service = new LeaguesService(repo);
    await service.searchLeagues('100%_cup');
    const where = repo.find.mock.calls[0][0].where;
    const value = (where[0].name as { _value: string })._value;
    expect(value).toBe('%100\\%\\_cup%');
  });
});
