import { UsersService } from './users.service';

const DAY = 86_400_000;

function build(subRows: unknown[]) {
  const pageRows = [
    {
      id: 'u1',
      email: 'a@x.co',
      isVip: true,
      vipExpiresAt: new Date(Date.now() - DAY),
    },
    { id: 'u2', email: 'b@x.co', isVip: false, vipExpiresAt: null },
  ];
  const qb: any = {
    where: jest.fn().mockReturnThis(),
    clone: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    offset: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    orWhere: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(pageRows),
    getCount: jest.fn().mockResolvedValue(2),
  };
  const repo: any = {
    createQueryBuilder: jest.fn().mockReturnValue(qb),
    find: jest.fn().mockResolvedValue([]),
    query: jest.fn().mockResolvedValue(subRows),
  };
  return { svc: new UsersService(repo, {} as any), repo };
}

describe('admin users list/search: subscription summary (S15)', () => {
  const graceEnd = new Date(Date.now() + 2 * DAY);
  const pastDue = {
    userId: 'u1',
    status: 'past_due',
    currentPeriodEnd: new Date(Date.now() - DAY),
    graceEndsAt: graceEnd,
  };

  it('adds subscription {status,currentPeriodEnd,accessEndsAt,inGrace} per user with ONE batched query', async () => {
    const { svc, repo } = build([pastDue]);
    const res: any = await svc.getAllUsers({ page: 1, limit: 20 });
    expect(repo.query).toHaveBeenCalledTimes(1);
    const [sql, params] = repo.query.mock.calls[0];
    expect(sql).toContain('DISTINCT ON');
    expect(params).toEqual([['u1', 'u2']]);
    expect(res.data[0].subscription).toEqual({
      status: 'past_due',
      currentPeriodEnd: pastDue.currentPeriodEnd,
      accessEndsAt: graceEnd,
      inGrace: true,
    });
    expect(res.data[1].subscription).toBeNull();
  });

  it('search results carry the same summary', async () => {
    const { svc, repo } = build([pastDue]);
    const res: any[] = await svc.searchUsers('a@x');
    expect(repo.query).toHaveBeenCalledTimes(1);
    expect(res[0].subscription.inGrace).toBe(true);
    expect(res[1].subscription).toBeNull();
  });

  it('no extra query for an empty page', async () => {
    const { svc, repo } = build([]);
    repo.createQueryBuilder().getMany.mockResolvedValue([]);
    await svc.getAllUsers({ page: 9, limit: 20 });
    expect(repo.query).not.toHaveBeenCalled();
  });
});
