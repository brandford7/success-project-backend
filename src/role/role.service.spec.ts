import { NotFoundException } from '@nestjs/common';
import { RolesService } from './role.service';

describe('RolesService', () => {
  it('findByNames returns the roles when all exist', async () => {
    const repo: any = {
      find: jest.fn().mockResolvedValue([{ name: 'user' }, { name: 'admin' }]),
    };
    const roles = await new RolesService(repo).findByNames(['user', 'admin']);
    expect(roles).toHaveLength(2);
  });

  it('findByNames names the missing roles instead of silently dropping them', async () => {
    const repo: any = { find: jest.fn().mockResolvedValue([{ name: 'user' }]) };
    await expect(
      new RolesService(repo).findByNames(['user', 'superadmin']),
    ).rejects.toThrow(/superadmin/);
    await expect(
      new RolesService(repo).findByNames(['user', 'superadmin']),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('ensureDefaultRoles only creates the roles that are missing', async () => {
    const repo: any = {
      findOne: jest
        .fn()
        .mockResolvedValueOnce({ name: 'user' })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ name: 'tipster' }),
      create: jest.fn((x) => x),
      save: jest.fn(),
    };
    await new RolesService(repo).ensureDefaultRoles();
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.save.mock.calls[0][0].name).toBe('admin');
  });
});
