import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { User } from '../users/entities/user.entity';

const PASSWORD = 'Correct-Horse-9';

function makeUser(overrides: Partial<User> = {}): User {
  const u = new User();
  Object.assign(
    u,
    {
      id: 'u1',
      email: 'a@b.co',
      phoneNumber: null,
      password: bcrypt.hashSync(PASSWORD, 4),
      roles: [{ name: 'user' }],
      tokenVersion: 0,
      failedLoginAttempts: 0,
      lockedUntil: null,
      emailVerifiedAt: null,
      isVip: false,
      vipExpiresAt: null,
      createdAt: new Date(),
    },
    overrides,
  );
  return u;
}

function build(foundUser: User | null) {
  const updateQb: any = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({}),
  };
  const selectQb: any = {
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(foundUser),
  };
  const userRepository: any = {
    createQueryBuilder: jest.fn((alias?: string) =>
      alias ? selectQb : updateQb,
    ),
    update: jest.fn().mockResolvedValue({}),
    findOne: jest.fn().mockResolvedValue(null),
    // UPDATE ... RETURNING comes back from TypeORM as [rows, rowCount]
    query: jest
      .fn()
      .mockResolvedValue([[{ attempts: 3, locked: new Date() }], 1]),
  };
  const userTokens: any = {
    update: jest.fn(),
    save: jest.fn(),
    create: jest.fn((x) => x),
    findOne: jest.fn().mockResolvedValue(null),
  };
  const usersService: any = {
    findByEmail: jest.fn().mockResolvedValue(null),
    findByPhone: jest.fn().mockResolvedValue(null),
    findAuthUser: jest.fn().mockResolvedValue(null),
    create: jest.fn((dto) =>
      Promise.resolve(
        makeUser({ email: dto.email ?? null, password: dto.password }),
      ),
    ),
  };
  const tokenService: any = {
    issueNewSession: jest.fn().mockResolvedValue({
      accessToken: 'a',
      refreshToken: 'r',
      expiresIn: 900,
    }),
    generateOpaqueToken: jest.fn().mockReturnValue('raw-reset-token'),
  };
  const emailService: any = {
    sendWelcomeEmail: jest.fn().mockResolvedValue(undefined),
    sendEmailVerification: jest.fn().mockResolvedValue(undefined),
    sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
  };
  const config: any = {
    bcryptRounds: 4,
    maxFailedLogins: 3,
    lockoutBaseSeconds: 60,
    lockoutMaxSeconds: 3600,
  };
  const dataSource: any = {};
  const service = new AuthService(
    userRepository,
    userTokens,
    usersService,
    tokenService,
    emailService,
    config,
    dataSource,
  );
  return {
    service,
    userRepository,
    userTokens,
    usersService,
    tokenService,
    emailService,
    updateQb,
  };
}

describe('AuthService', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('login', () => {
    it('issues a session on correct credentials and resets the failure counter', async () => {
      const { service, tokenService, userRepository } = build(makeUser());
      const res = await service.login(
        { identifier: 'a@b.co', password: PASSWORD },
        {},
      );
      expect(res.accessToken).toBe('a');
      expect(res.refreshToken).toBe('r');
      expect(tokenService.issueNewSession).toHaveBeenCalled();
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'u1' },
        expect.objectContaining({ failedLoginAttempts: 0, lockedUntil: null }),
      );
      expect(JSON.stringify(res)).not.toContain('"password"');
    });

    it('unknown user and wrong password are indistinguishable', async () => {
      const unknown = build(null);
      const wrong = build(makeUser());

      const e1 = await unknown.service
        .login({ identifier: 'ghost@x.co', password: 'whatever1A' }, {})
        .catch((e: unknown) => e);
      const e2 = await wrong.service
        .login({ identifier: 'a@b.co', password: 'Wrong-Pass-1' }, {})
        .catch((e: unknown) => e);

      expect(e1).toBeInstanceOf(UnauthorizedException);
      expect(e2).toBeInstanceOf(UnauthorizedException);
      expect((e1 as Error).message).toBe((e2 as Error).message);
    });

    it('does a real bcrypt comparison even when the user does not exist (timing parity)', async () => {
      const spy = jest.spyOn(bcrypt, 'compare');
      const { service } = build(null);
      await service
        .login({ identifier: 'ghost@x.co', password: 'whatever1A' }, {})
        .catch(() => undefined);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('records a failed attempt AND decides the lock in one atomic statement', async () => {
      const { service, userRepository, updateQb } = build(
        makeUser({ failedLoginAttempts: 0 }), // stale in-memory count must not matter
      );
      await service
        .login({ identifier: 'a@b.co', password: 'Wrong-Pass-1' }, {})
        .catch(() => undefined);
      expect(userRepository.query).toHaveBeenCalledTimes(1);
      const [sql, params] = userRepository.query.mock.calls[0];
      expect(sql).toMatch(/UPDATE users SET/);
      expect(sql).toMatch(/"failedLoginAttempts" \+ 1 >= \$2::int/);
      expect(sql).toMatch(/RETURNING/);
      expect(params).toEqual(['u1', 3, 60, 3600]);
      // no separate read-modify-write path
      expect(updateQb.set).not.toHaveBeenCalled();
    });

    it('N parallel wrong guesses each go through the atomic statement', async () => {
      const { service, userRepository } = build(makeUser());
      await Promise.all(
        Array.from({ length: 5 }, () =>
          service
            .login({ identifier: 'a@b.co', password: 'Wrong-Pass-1' }, {})
            .catch(() => undefined),
        ),
      );
      expect(userRepository.query).toHaveBeenCalledTimes(5);
    });

    it('a locked account is indistinguishable from an unknown one (same 401, same body, still does bcrypt work)', async () => {
      const spy = jest.spyOn(bcrypt, 'compare');
      const user = makeUser({ lockedUntil: new Date(Date.now() + 60_000) });
      const locked = build(user);
      const unknown = build(null);

      const e1 = await locked.service
        .login({ identifier: 'a@b.co', password: PASSWORD }, {})
        .catch((e: unknown) => e);
      const e2 = await unknown.service
        .login({ identifier: 'ghost@x.co', password: PASSWORD }, {})
        .catch((e: unknown) => e);

      expect(e1).toBeInstanceOf(UnauthorizedException);
      expect((e1 as UnauthorizedException).getResponse()).toEqual(
        (e2 as UnauthorizedException).getResponse(),
      );
      // the account's real hash was never compared (no password oracle) ...
      expect(spy.mock.calls.every((c) => c[1] !== user.password)).toBe(true);
      // ... but the same amount of work was done (decoy), for timing parity
      expect(spy).toHaveBeenCalledTimes(2);
      expect(locked.userRepository.query).not.toHaveBeenCalled();
    });
  });

  describe('register', () => {
    it('always assigns only the user role, whatever the payload says', async () => {
      const { service, usersService } = build(null);
      await service.register(
        {
          email: 'new@b.co',
          password: PASSWORD,
          roleNames: ['admin'],
          isVip: true,
        } as any,
        {},
      );
      expect(usersService.create).toHaveBeenCalledWith(
        expect.objectContaining({ roleNames: ['user'] }),
      );
      const arg = usersService.create.mock.calls[0][0];
      expect(arg).not.toHaveProperty('isVip');
    });

    it('stores a bcrypt hash, never the plaintext password', async () => {
      const { service, usersService } = build(null);
      await service.register({ email: 'new@b.co', password: PASSWORD }, {});
      const stored = usersService.create.mock.calls[0][0].password;
      expect(stored).not.toBe(PASSWORD);
      expect(await bcrypt.compare(PASSWORD, stored)).toBe(true);
    });
  });

  describe('forgotPassword', () => {
    it('gives the same response and sends nothing for an unknown address', async () => {
      const { service, userTokens, emailService } = build(null);
      const res = await service.forgotPassword({ email: 'ghost@x.co' }, {});
      expect(res.message).toMatch(/If that email exists/);
      expect(userTokens.save).not.toHaveBeenCalled();
      expect(emailService.sendPasswordResetEmail).not.toHaveBeenCalled();
    });

    it('stores only a hash of the emailed token', async () => {
      const { service, userRepository, userTokens, emailService } = build(null);
      userRepository.findOne.mockResolvedValue(makeUser());
      await service.forgotPassword({ email: 'a@b.co' }, {});
      const emailedRaw = emailService.sendPasswordResetEmail.mock.calls[0][1];
      const saved = userTokens.save.mock.calls[0][0];
      expect(emailedRaw).toBe('raw-reset-token');
      expect(saved.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(saved.tokenHash).not.toBe(emailedRaw);
    });
  });

  describe('resetPassword', () => {
    it('rejects an unknown or consumed token with a generic error', async () => {
      const { service } = build(null);
      await expect(
        service.resetPassword({ token: 'nope', newPassword: PASSWORD }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
