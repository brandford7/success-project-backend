import { BadRequestException, ConflictException } from '@nestjs/common';
import { UsersService } from './users.service';

function build(existing: unknown = null) {
  const repo: any = {
    findOne: jest.fn().mockResolvedValue(existing),
    create: jest.fn((x) => x),
    save: jest.fn((x) => Promise.resolve(x)),
  };
  const roles: any = {
    findByNames: jest.fn().mockResolvedValue([{ name: 'user' }]),
  };
  return { service: new UsersService(repo, roles), repo, roles };
}

describe('UsersService.create', () => {
  it('refuses to create a user with the admin role (privilege-escalation guard)', async () => {
    const { service, repo } = build();
    await expect(
      service.create({
        email: 'x@y.co',
        password: 'Password1!',
        roleNames: ['user', 'admin'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("defaults to the 'user' role", async () => {
    const { service, roles } = build();
    await service.create({ email: 'x@y.co', password: 'hash' });
    expect(roles.findByNames).toHaveBeenCalledWith(['user']);
  });

  it('rejects a duplicate email', async () => {
    const { service } = build({ id: 'existing' });
    await expect(
      service.create({ email: 'x@y.co', password: 'hash' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('UsersService.removeRoleFromUser', () => {
  it('will not strip a user of their last role', async () => {
    const { service, repo } = build({ id: 'u', roles: [{ name: 'user' }] });
    await expect(
      service.removeRoleFromUser('u', 'user'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });
});
