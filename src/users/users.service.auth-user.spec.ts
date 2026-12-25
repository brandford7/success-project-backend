import { UsersService } from './users.service';
import { User } from './entities/user.entity';
import { Role } from '../role/entities/role.entity';

function build(rows: unknown[]) {
  const repo: any = { query: jest.fn().mockResolvedValue(rows) };
  return { service: new UsersService(repo, {} as any), repo };
}

const ID = '7d444840-9dc0-41d4-8a8d-5cb1b1b1b1b1';

describe('UsersService.findAuthUser (JWT hot path)', () => {
  it('returns null without touching the database for a malformed id', async () => {
    const { service, repo } = build([]);
    await expect(service.findAuthUser('not-a-uuid')).resolves.toBeNull();
    expect(repo.query).not.toHaveBeenCalled();
  });

  it('returns null for an unknown user (the strategy turns this into a 401)', async () => {
    const { service } = build([]);
    await expect(service.findAuthUser(ID)).resolves.toBeNull();
  });

  it('builds real User/Role instances with the fields the guards read', async () => {
    const { service, repo } = build([
      {
        id: ID,
        email: 'a@b.co',
        phoneNumber: null,
        tokenVersion: 3,
        isVip: true,
        vipExpiresAt: new Date('2030-01-01T00:00:00Z'),
        roles: [
          {
            id: 'r1',
            name: 'admin',
            description: null,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    ]);
    const user = await service.findAuthUser(ID);
    expect(user).toBeInstanceOf(User);
    expect(user!.tokenVersion).toBe(3);
    expect(user!.roles[0]).toBeInstanceOf(Role);
    expect(user!.isAdmin()).toBe(true);
    expect(user!.hasActiveVip()).toBe(true);
    // select:false columns are never requested.
    const sql = String(repo.query.mock.calls[0][0]);
    expect(sql).not.toMatch(/password|lockedUntil|failedLoginAttempts/);
    expect(repo.query.mock.calls[0][1]).toEqual([ID]);
  });
});
