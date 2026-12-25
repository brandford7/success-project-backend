import 'reflect-metadata';
import { UsersController } from './users.controller';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { User } from './entities/user.entity';

describe('UsersController', () => {
  const proto: any = UsersController.prototype;

  it('has NO self-service VIP upgrade route (it used to grant free VIP to anyone)', () => {
    const names = Object.getOwnPropertyNames(proto);
    expect(names).not.toContain('upgradeToVip');
    expect(names.some((n) => /upgrade/i.test(n))).toBe(false);
  });

  it.each([
    'getAllUsers',
    'searchUsers',
    'grantVip',
    'extendVip',
    'revokeVip',
    'getVipStats',
    'checkExpiredVips',
    'updateUserRoles',
    'addRoleToUser',
    'removeRoleFromUser',
  ])('%s requires the admin role', (handler) => {
    expect(Reflect.getMetadata(ROLES_KEY, proto[handler])).toEqual(['admin']);
  });

  it('GET /users/me returns an allowlisted DTO with no password hash or internals', () => {
    const u = new User();
    Object.assign(u, {
      id: 'u1',
      email: 'a@b.co',
      phoneNumber: null,
      password: '$2b$12$secrethash',
      tokenVersion: 5,
      failedLoginAttempts: 2,
      roles: [{ name: 'user' }],
      isVip: false,
      vipExpiresAt: null,
      emailVerifiedAt: null,
      createdAt: new Date(),
    });
    const controller = new UsersController({} as any, {} as any, {} as any);
    const json = JSON.stringify(controller.getMe(u));
    expect(json).not.toContain('secrethash');
    expect(json).not.toContain('tokenVersion');
    expect(json).not.toContain('failedLoginAttempts');
    expect(json).toContain('a@b.co');
  });

  it('admin VIP grant routes through the audited subscription service', async () => {
    const subs: any = { adminGrantDuration: jest.fn().mockResolvedValue({}) };
    const controller = new UsersController({} as any, subs, {} as any);
    await controller.grantVip({ id: 'admin-1' } as any, 'target', {
      duration: 30,
    });
    expect(subs.adminGrantDuration).toHaveBeenCalledWith(
      'admin-1',
      'target',
      30,
      'admin_grant',
    );
  });
});
