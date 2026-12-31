import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { KeyedRateLimiter } from '../common/keyed-rate-limiter';
import { User } from '../users/entities/user.entity';
import { UserTokenType } from './entities/user-token.entity';
import { ContactPhoneDto } from './dto/contact-phone.dto';
import { ChangeEmailDto } from './dto/change-email.dto';
import { PublicUserDto } from './dto/auth-response.dto';
import { maskEmail } from '../email/email.service';

const PASSWORD = 'Correct-Horse-9';
const HASH = bcrypt.hashSync(PASSWORD, 4);

function makeUser(overrides: Partial<User> = {}): User {
  const u = new User();
  Object.assign(
    u,
    {
      id: 'u1',
      email: null,
      phoneNumber: '+233241234567',
      password: HASH,
      roles: [{ name: 'user' }],
      tokenVersion: 0,
      emailVerifiedAt: null,
      pendingEmail: null,
      contactPhone: null,
      contactPhoneVerifiedAt: null,
      isVip: false,
      vipExpiresAt: null,
      createdAt: new Date(),
    },
    overrides,
  );
  return u;
}

interface LockedRow {
  email: string | null;
  emailVerifiedAt: Date | null;
  pendingEmail: string | null;
}

function build(opts: {
  user?: User | null;
  owner?: User | null;
  tokenRecord?: unknown;
  lockedRow?: LockedRow;
  takenAtVerify?: boolean;
  updateError?: unknown;
}) {
  const user = opts.user === undefined ? makeUser() : opts.user;
  const userRepository: any = {
    findOne: jest.fn().mockResolvedValue(user),
    update: jest.fn().mockResolvedValue({}),
  };
  const userTokens: any = {
    update: jest.fn().mockResolvedValue({}),
    save: jest.fn().mockResolvedValue({}),
    create: jest.fn((x) => x),
    findOne: jest.fn().mockResolvedValue(opts.tokenRecord ?? null),
  };
  const usersService: any = {
    findByEmail: jest.fn().mockResolvedValue(opts.owner ?? null),
    findAuthUser: jest.fn(() => Promise.resolve(user)),
  };
  const tokenService: any = {
    generateOpaqueToken: jest.fn().mockReturnValue('raw-verify-token'),
  };
  const emailService: any = {
    sendEmailVerification: jest.fn().mockResolvedValue(undefined),
    sendEmailChangedNotice: jest.fn().mockResolvedValue(undefined),
  };
  const config: any = { bcryptRounds: 4 };

  // Transaction manager used by verifyEmail / cancelPendingEmail.
  const consumeQb: any = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const txUserRepo: any = {
    update: jest.fn(() =>
      opts.updateError
        ? Promise.reject(opts.updateError as Error)
        : Promise.resolve({ affected: 1 }),
    ),
  };
  const txTokenRepo: any = {
    createQueryBuilder: jest.fn(() => consumeQb),
    update: jest.fn().mockResolvedValue({}),
  };
  const manager: any = {
    getRepository: jest.fn((entity: { name: string }) =>
      entity.name === 'User' ? txUserRepo : txTokenRepo,
    ),
    query: jest.fn((sql: string) => {
      if (sql.includes('FOR UPDATE')) {
        return Promise.resolve(opts.lockedRow ? [opts.lockedRow] : []);
      }
      return Promise.resolve(opts.takenAtVerify ? [{ '?column?': 1 }] : []);
    }),
  };
  const dataSource: any = {
    transaction: jest.fn((fn: (m: unknown) => unknown) => fn(manager)),
  };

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
    emailService,
    manager,
    txUserRepo,
    txTokenRepo,
  };
}

const usableToken = {
  id: 't1',
  userId: 'u1',
  type: UserTokenType.EMAIL_VERIFICATION,
  isUsable: () => true,
};

/** Lets the fire-and-forget mail promise settle. */
const flush = () => new Promise((r) => setImmediate(r));

describe('Account contact details', () => {
  describe('POST /auth/me/email (requestEmailChange)', () => {
    it('refuses a wrong current password and saves nothing', async () => {
      const { service, userRepository, emailService } = build({});
      await expect(
        service.requestEmailChange('u1', {
          email: 'new@b.co',
          currentPassword: 'Wrong-Pass-1',
        }),
      ).rejects.toThrow(
        new BadRequestException('Current password is incorrect'),
      );
      expect(userRepository.update).not.toHaveBeenCalled();
      expect(emailService.sendEmailVerification).not.toHaveBeenCalled();
    });

    it('refuses an email used by another account, with the register wording', async () => {
      const { service, userRepository } = build({
        owner: makeUser({ id: 'u2', email: 'taken@b.co' }),
      });
      const err = await service
        .requestEmailChange('u1', {
          email: 'Taken@B.co ',
          currentPassword: PASSWORD,
        })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as Error).message).toBe('Email already registered');
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('refuses the address that is already the account email', async () => {
      const { service } = build({ user: makeUser({ email: 'me@b.co' }) });
      await expect(
        service.requestEmailChange('u1', {
          email: 'me@b.co',
          currentPassword: PASSWORD,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('saves a normalised pendingEmail (email untouched) and mails the link to it', async () => {
      const user = makeUser({ email: 'old@b.co', emailVerifiedAt: new Date() });
      const { service, userRepository, userTokens, emailService } = build({
        user,
      });
      const res = await service.requestEmailChange('u1', {
        email: '  New@B.co',
        currentPassword: PASSWORD,
      });
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'u1' },
        { pendingEmail: 'new@b.co' },
      );
      // never touches the sign-in email
      expect(userRepository.update.mock.calls[0][1]).not.toHaveProperty(
        'email',
      );
      // older links invalidated, a fresh one stored (hash only) and sent
      expect(userTokens.update).toHaveBeenCalledWith(
        expect.objectContaining({ type: UserTokenType.EMAIL_VERIFICATION }),
        expect.objectContaining({ consumedAt: expect.any(Date) }),
      );
      expect(userTokens.save.mock.calls[0][0].tokenHash).toMatch(
        /^[0-9a-f]{64}$/,
      );
      expect(emailService.sendEmailVerification).toHaveBeenCalledWith(
        'new@b.co',
        'raw-verify-token',
      );
      expect(res).toBeInstanceOf(PublicUserDto);
      expect(JSON.stringify(res)).not.toContain('password');
    });

    it('a mail failure does not lose the saved request', async () => {
      const { service, emailService, userRepository } = build({});
      emailService.sendEmailVerification.mockRejectedValue(new Error('down'));
      await expect(
        service.requestEmailChange('u1', {
          email: 'new@b.co',
          currentPassword: PASSWORD,
        }),
      ).resolves.toBeInstanceOf(PublicUserDto);
      expect(userRepository.update).toHaveBeenCalled();
    });
  });

  describe('a pending email does not sign in until verified', () => {
    it('login looks up the sign-in email column only, never pendingEmail', async () => {
      const where = jest.fn().mockReturnThis();
      const qb: any = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where,
        getOne: jest.fn().mockResolvedValue(null),
      };
      const { service } = build({});
      (service as any).userRepository.createQueryBuilder = () => qb;
      await expect(
        service.login({ identifier: 'pending@b.co', password: PASSWORD }, {}),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(where).toHaveBeenCalledWith('user.email = :identifier', {
        identifier: 'pending@b.co',
      });
      expect(JSON.stringify(where.mock.calls)).not.toContain('pendingEmail');
    });
  });

  describe('verifyEmail', () => {
    it('sign-up verification is unchanged: marks the email verified, no swap, no notice', async () => {
      const { service, txUserRepo, emailService } = build({
        tokenRecord: usableToken,
        lockedRow: {
          email: 'a@b.co',
          emailVerifiedAt: null,
          pendingEmail: null,
        },
      });
      await service.verifyEmail('raw');
      expect(txUserRepo.update).toHaveBeenCalledWith(
        { id: 'u1' },
        { emailVerifiedAt: expect.any(Date) },
      );
      await flush();
      expect(emailService.sendEmailChangedNotice).not.toHaveBeenCalled();
    });

    it('swaps in the pending email, clears it and notifies the old verified address', async () => {
      const { service, txUserRepo, emailService } = build({
        tokenRecord: usableToken,
        lockedRow: {
          email: 'old@b.co',
          emailVerifiedAt: new Date(),
          pendingEmail: 'new@b.co',
        },
      });
      await expect(service.verifyEmail('raw')).resolves.toEqual({
        message: 'Email verified successfully',
      });
      expect(txUserRepo.update).toHaveBeenCalledWith(
        { id: 'u1' },
        {
          email: 'new@b.co',
          emailVerifiedAt: expect.any(Date),
          pendingEmail: null,
        },
      );
      await flush();
      expect(emailService.sendEmailChangedNotice).toHaveBeenCalledWith(
        'old@b.co',
        'new@b.co',
      );
    });

    it('a phone-only account gains its first email with no notice (nobody to notify)', async () => {
      const { service, txUserRepo, emailService } = build({
        tokenRecord: usableToken,
        lockedRow: {
          email: null,
          emailVerifiedAt: null,
          pendingEmail: 'new@b.co',
        },
      });
      await service.verifyEmail('raw');
      expect(txUserRepo.update.mock.calls[0][1].email).toBe('new@b.co');
      await flush();
      expect(emailService.sendEmailChangedNotice).not.toHaveBeenCalled();
    });

    it('refuses when another account took the address since the request', async () => {
      const { service, txUserRepo, emailService } = build({
        tokenRecord: usableToken,
        lockedRow: {
          email: null,
          emailVerifiedAt: null,
          pendingEmail: 'new@b.co',
        },
        takenAtVerify: true,
      });
      await expect(service.verifyEmail('raw')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(txUserRepo.update).not.toHaveBeenCalled();
      await flush();
      expect(emailService.sendEmailChangedNotice).not.toHaveBeenCalled();
    });

    it('turns the unique-index race (23505) at the swap into a 409, not a 500', async () => {
      const race = new QueryFailedError('UPDATE users', [], {
        code: '23505',
      } as any);
      (race as any).driverError = { code: '23505' };
      const { service, emailService } = build({
        tokenRecord: usableToken,
        lockedRow: {
          email: 'old@b.co',
          emailVerifiedAt: new Date(),
          pendingEmail: 'new@b.co',
        },
        updateError: race,
      });
      await expect(service.verifyEmail('raw')).rejects.toBeInstanceOf(
        ConflictException,
      );
      await flush();
      expect(emailService.sendEmailChangedNotice).not.toHaveBeenCalled();
    });

    it('still rejects an unknown token', async () => {
      const { service } = build({});
      await expect(service.verifyEmail('nope')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('DELETE /auth/me/pending-email', () => {
    it('clears pendingEmail and kills the link already sent', async () => {
      const { service, txUserRepo, txTokenRepo } = build({});
      await service.cancelPendingEmail('u1');
      expect(txUserRepo.update).toHaveBeenCalledWith(
        { id: 'u1' },
        { pendingEmail: null },
      );
      expect(txTokenRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u1',
          type: UserTokenType.EMAIL_VERIFICATION,
        }),
        { consumedAt: expect.any(Date) },
      );
    });
  });

  describe('PUT /auth/me/phone (setContactPhone)', () => {
    it('normalises the typed number to E.164 in the DTO', async () => {
      const dto = plainToInstance(ContactPhoneDto, {
        phoneNumber: '+91 98765 43210',
        currentPassword: 'x',
      });
      expect(await validate(dto)).toHaveLength(0);
      expect(dto.phoneNumber).toBe('+919876543210');

      const bad = plainToInstance(ContactPhoneDto, {
        phoneNumber: '024 123 4567',
        currentPassword: 'x',
      });
      const errors = await validate(bad);
      expect(errors[0].constraints).toHaveProperty('matches');
    });

    it('saves it unverified without any uniqueness lookup (reserves nothing)', async () => {
      const user = makeUser({ email: 'a@b.co', phoneNumber: null });
      const { service, userRepository, usersService } = build({ user });
      usersService.findByPhone = jest.fn();
      await service.setContactPhone('u1', {
        phoneNumber: '+919876543210',
        currentPassword: PASSWORD,
      });
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'u1' },
        { contactPhone: '+919876543210', contactPhoneVerifiedAt: null },
      );
      expect(usersService.findByPhone).not.toHaveBeenCalled();
      expect(userRepository.update.mock.calls[0][1]).not.toHaveProperty(
        'phoneNumber',
      );
    });

    it('refuses a wrong current password', async () => {
      const { service, userRepository } = build({});
      await expect(
        service.setContactPhone('u1', {
          phoneNumber: '+919876543210',
          currentPassword: 'Wrong-Pass-1',
        }),
      ).rejects.toThrow('Current password is incorrect');
      expect(userRepository.update).not.toHaveBeenCalled();
    });

    it("refuses the account's own sign-in phone", async () => {
      const { service } = build({});
      await expect(
        service.setContactPhone('u1', {
          phoneNumber: '+233241234567',
          currentPassword: PASSWORD,
        }),
      ).rejects.toThrow('This is already your sign-in phone number');
    });

    it('DELETE clears it', async () => {
      const { service, userRepository } = build({});
      await service.removeContactPhone('u1');
      expect(userRepository.update).toHaveBeenCalledWith(
        { id: 'u1' },
        { contactPhone: null, contactPhoneVerifiedAt: null },
      );
    });
  });

  describe('public user output', () => {
    it('exposes pendingEmail and contactPhone, and contactPhoneVerified is false', () => {
      const dto = PublicUserDto.from(
        makeUser({ pendingEmail: 'p@b.co', contactPhone: '+919876543210' }),
      );
      expect(dto.pendingEmail).toBe('p@b.co');
      expect(dto.contactPhone).toBe('+919876543210');
      expect(dto.contactPhoneVerified).toBe(false);
    });

    it('defaults to null when the columns were not loaded', () => {
      const u = makeUser();
      delete (u as any).pendingEmail;
      delete (u as any).contactPhone;
      const dto = PublicUserDto.from(u);
      expect(dto.pendingEmail).toBeNull();
      expect(dto.contactPhone).toBeNull();
    });
  });

  describe('ChangeEmailDto', () => {
    it('trims and lower-cases the address, and needs the password', async () => {
      const dto = plainToInstance(ChangeEmailDto, { email: ' A@B.Co ' });
      const errors = await validate(dto);
      expect(dto.email).toBe('a@b.co');
      expect(errors.map((e) => e.property)).toEqual(['currentPassword']);
    });
  });

  it('the change notice masks the new address', () => {
    expect(maskEmail('jane.doe@example.com')).toBe('j***@example.com');
    expect(maskEmail('<x>@e.co')).toBe('***@e.co');
  });

  describe('rate limits (controller)', () => {
    function controllerWith(blockedAfter: number) {
      let hits = 0;
      const storage = {
        increment: jest.fn((...args: unknown[]) => {
          void args;
          hits++;
          return Promise.resolve({
            isBlocked: hits > blockedAfter,
            timeToExpire: 3600,
            timeToBlockExpire: hits > blockedAfter ? 3600 : 0,
            totalHits: hits,
          });
        }),
      };
      const authService: any = {
        requestEmailChange: jest.fn().mockResolvedValue({}),
      };
      const controller = new AuthController(
        authService,
        new KeyedRateLimiter(storage),
        { ssrProxySecret: undefined } as any,
      );
      return { controller, authService, storage };
    }

    it('allows 3 email-change requests an hour per user, then 429 without calling the service', async () => {
      const { controller, authService, storage } = controllerWith(3);
      const user = makeUser();
      const dto = { email: 'n@b.co', currentPassword: PASSWORD };
      for (let i = 0; i < 3; i++) {
        await controller.requestEmailChange(user, dto);
      }
      const err = await controller
        .requestEmailChange(user, dto)
        .catch((e: unknown) => e);
      expect((err as { getStatus(): number }).getStatus()).toBe(429);
      expect(authService.requestEmailChange).toHaveBeenCalledTimes(3);
      // keyed per user, 3 per hour
      expect(storage.increment.mock.calls[0]).toEqual(
        expect.arrayContaining([3_600_000, 3]),
      );
      expect(storage.increment.mock.calls[0][0]).toBe(
        KeyedRateLimiter.digest('email-change-user:u1'),
      );
    });
  });
});
