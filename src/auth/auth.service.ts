import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';

import { UsersService } from '../users/users.service';
import { EmailService } from '../email/email.service';
import { AppConfigService } from '../config/app-config.service';
import { User } from '../users/entities/user.entity';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { AuthResponseDto, SessionDto } from './dto/auth-response.dto';
import { UserToken, UserTokenType } from './entities/user-token.entity';
import { RefreshTokenRevokeReason } from './entities/refresh-token.entity';
import { IssuedTokens, RequestContext, TokenService } from './token.service';
import { phoneLookupCandidates } from '../common/phone';

/**
 * A bcrypt hash of a random string, used as a decoy when the identifier in a
 * login attempt doesn't exist.
 *
 * Without it, "unknown user" returns in ~0ms while "known user, wrong
 * password" takes the full bcrypt work factor (~100ms+ at cost 12). That
 * difference is trivially measurable over the network and turns the login
 * endpoint into a user-enumeration oracle regardless of how carefully the
 * response body is worded.
 */
const DECOY_HASH_PLACEHOLDER = '$2b$12$' + 'x'.repeat(53);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Lazily computed real bcrypt hash used for the timing decoy. */
  private decoyHash: string | null = null;

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(UserToken)
    private readonly userTokens: Repository<UserToken>,
    private readonly usersService: UsersService,
    private readonly tokenService: TokenService,
    private readonly emailService: EmailService,
    private readonly config: AppConfigService,
    private readonly dataSource: DataSource,
  ) {}

  // ===========================================================================
  // Registration
  // ===========================================================================

  async register(
    registerDto: RegisterDto,
    ctx: RequestContext = {},
  ): Promise<AuthResponseDto> {
    const { email, phoneNumber, password } = registerDto;

    if (!email && !phoneNumber) {
      throw new BadRequestException(
        'Either email or phone number must be provided',
      );
    }

    // NOTE ON ENUMERATION: registration necessarily reveals whether an
    // identifier is taken — there is no way to both reject duplicates and hide
    // that fact. We accept that (it is the standard trade-off) and instead
    // throttle this route hard, so the disclosure cannot be used to sweep a
    // list of addresses. `forgot-password` and `login`, which have no such
    // excuse, are fully non-disclosing.
    if (email && (await this.usersService.findByEmail(email))) {
      throw new ConflictException('Email already registered');
    }
    if (phoneNumber && (await this.usersService.findByPhone(phoneNumber))) {
      throw new ConflictException('Phone number already registered');
    }

    const hashedPassword = await bcrypt.hash(
      password,
      this.config.bcryptRounds,
    );

    // PRIVILEGE ESCALATION GUARD: the role list is hard-coded, never taken
    // from the request. RegisterDto additionally has no `roleNames`,
    // `isVip` or `tokenVersion` field, and the global ValidationPipe runs
    // with `forbidNonWhitelisted`, so submitting one is a 400 rather than a
    // silently-ignored (or worse, honoured) field.
    const user = await this.usersService.create({
      email,
      phoneNumber,
      password: hashedPassword,
      roleNames: ['user'],
    });

    const tokens = await this.tokenService.issueNewSession(user, ctx);

    if (user.email) {
      // Fire-and-forget: a mail outage must not fail registration.
      void this.sendVerificationEmail(user).catch((error: unknown) => {
        this.logger.error(
          `Failed to send verification email for user ${user.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      });
      void this.emailService
        .sendWelcomeEmail(user.email, user.getDisplayName())
        .catch((error: unknown) => {
          this.logger.error(
            `Failed to send welcome email for user ${user.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        });
    }

    return AuthResponseDto.from(tokens, user);
  }

  // ===========================================================================
  // Login
  // ===========================================================================

  async login(
    loginDto: LoginDto,
    ctx: RequestContext = {},
  ): Promise<AuthResponseDto> {
    const { identifier, password } = loginDto;

    // Explicitly select the columns excluded by default (`select: false`).
    const user = await this.findUserForAuth(identifier);

    if (!user) {
      // Burn the same amount of CPU as a real password check so that response
      // time does not reveal whether the account exists.
      await this.burnTimingDecoy(password);
      throw new UnauthorizedException('Invalid credentials');
    }

    // Lockout is checked *before* the password comparison so a locked account
    // cannot be used as an online password oracle. A locked account is
    // indistinguishable from an unknown one or a wrong password: same 401,
    // same body, and the same bcrypt work (otherwise "locked" would confirm
    // the account exists, and tell an attacker their guesses landed).
    if (user.isLocked()) {
      await this.burnTimingDecoy(password);
      throw new UnauthorizedException('Invalid credentials');
    }

    const passwordMatches = await bcrypt.compare(password, user.password);

    if (!passwordMatches) {
      await this.recordFailedLogin(user);
      // Deliberately identical message and status to the unknown-user branch.
      throw new UnauthorizedException('Invalid credentials');
    }

    await this.recordSuccessfulLogin(user);

    const tokens = await this.tokenService.issueNewSession(user, ctx);
    // Re-read through the auth lookup so `user.isVip` in the response uses
    // the same entitlement rule as the guards (live subscription incl. grace).
    const fresh = await this.usersService.findAuthUser(user.id);
    return AuthResponseDto.from(tokens, fresh ?? user);
  }

  /**
   * Progressive backoff, decided entirely inside ONE atomic statement.
   *
   * The counter increment and the lock decision happen in the same
   * `UPDATE ... RETURNING`, so N parallel guesses are serialised by the row
   * lock and each sees the true post-increment count: the threshold-th
   * failure always trips the lock, no matter how the requests interleave
   * (the previous version computed the lock from a stale in-memory count).
   * Lock duration = base * 2^(attempts - threshold), capped.
   */
  private async recordFailedLogin(user: User): Promise<void> {
    const rows: unknown = await this.userRepository.query(
      `UPDATE users SET
         "failedLoginAttempts" = "failedLoginAttempts" + 1,
         "lockedUntil" = CASE
           WHEN "failedLoginAttempts" + 1 >= $2::int
           THEN now() + make_interval(
                  secs => LEAST($3::double precision
                                * power(2, "failedLoginAttempts" + 1 - $2::int),
                                $4::double precision))
           ELSE "lockedUntil" END
       WHERE id = $1
       RETURNING "failedLoginAttempts" AS attempts, "lockedUntil" AS locked`,
      [
        user.id,
        this.config.maxFailedLogins,
        this.config.lockoutBaseSeconds,
        this.config.lockoutMaxSeconds,
      ],
    );
    // node-postgres/TypeORM return `[rows, rowCount]` for UPDATE.
    const resultRows = (
      Array.isArray((rows as unknown[])[0]) ? (rows as unknown[][])[0] : rows
    ) as Array<{ attempts: number; locked: Date | null }>;
    const result = resultRows[0];

    if (result?.locked && result.attempts >= this.config.maxFailedLogins) {
      this.logger.warn(
        `Account ${user.id} locked until ${new Date(result.locked).toISOString()} after ${result.attempts} failed attempts`,
      );
    }
  }

  private async recordSuccessfulLogin(user: User): Promise<void> {
    await this.userRepository.update(
      { id: user.id },
      {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      },
    );
  }

  /**
   * Performs a real bcrypt comparison against a throwaway hash so the
   * unknown-user path costs the same as the wrong-password path.
   */
  private async burnTimingDecoy(password: string): Promise<void> {
    this.decoyHash ??= await bcrypt.hash(
      randomBytes(16).toString('hex'),
      this.config.bcryptRounds,
    );
    try {
      await bcrypt.compare(password, this.decoyHash);
    } catch {
      // A malformed decoy must never surface as a 500 on the login path.
      await bcrypt.compare(password, DECOY_HASH_PLACEHOLDER).catch(() => false);
    }
  }

  // ===========================================================================
  // Refresh / logout
  // ===========================================================================

  /**
   * Rotates a refresh token. Reuse of an already-spent token revokes the
   * whole family — see {@link TokenService.rotate}.
   */
  async refreshTokens(
    rawRefreshToken: string,
    ctx: RequestContext = {},
  ): Promise<AuthResponseDto> {
    const { tokens, user } = await this.tokenService.rotate(
      rawRefreshToken,
      ctx,
    );
    return AuthResponseDto.from(tokens, user);
  }

  /** Logs out the presented device only. */
  async logout(rawRefreshToken?: string): Promise<{ message: string }> {
    if (rawRefreshToken) {
      await this.tokenService.revokeByRawToken(
        rawRefreshToken,
        RefreshTokenRevokeReason.LOGOUT,
      );
    }
    // Always reports success: whether a given token existed is not information
    // the caller needs, and reporting it would leak token validity.
    return { message: 'Logged out successfully' };
  }

  /**
   * Hard cutoff for every session on every device.
   *
   * Revokes all refresh tokens *and* bumps `tokenVersion`, which immediately
   * invalidates outstanding access tokens too (JwtStrategy compares the `tv`
   * claim against the stored value on each request).
   */
  async invalidateAllSessions(
    userId: string,
    reason: RefreshTokenRevokeReason,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager
        .getRepository(User)
        .createQueryBuilder()
        .update(User)
        .set({ tokenVersion: () => '"tokenVersion" + 1' })
        .where('id = :userId', { userId })
        .execute();

      await this.tokenService.revokeAllForUser(userId, reason, manager);
    });
  }

  async logoutAllDevices(userId: string): Promise<{ message: string }> {
    await this.invalidateAllSessions(
      userId,
      RefreshTokenRevokeReason.LOGOUT_ALL,
    );
    return { message: 'All sessions have been revoked' };
  }

  async listSessions(
    userId: string,
    currentRawToken?: string,
    currentSessionId?: string,
  ): Promise<SessionDto[]> {
    const [sessions, currentFamilyId] = await Promise.all([
      this.tokenService.listActiveSessions(userId),
      currentSessionId
        ? Promise.resolve(currentSessionId)
        : currentRawToken
          ? this.tokenService.findFamilyIdByRawToken(currentRawToken)
          : Promise.resolve(null),
    ]);

    return sessions.map((s) =>
      SessionDto.from(s, s.familyId === currentFamilyId),
    );
  }

  /** Revokes one session lineage, verifying it belongs to the caller (IDOR). */
  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const session = await this.dataSource
      .getRepository('refresh_tokens')
      .findOne({ where: { id: sessionId } });

    const row = session as { userId?: string; familyId?: string } | null;

    // Ownership check: without it, any authenticated user could revoke any
    // other user's session by guessing an id.
    if (!row || row.userId !== userId) {
      throw new BadRequestException('Session not found');
    }

    await this.tokenService.revokeFamily(
      row.familyId!,
      RefreshTokenRevokeReason.LOGOUT,
    );
  }

  // ===========================================================================
  // Password change
  // ===========================================================================

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
  ): Promise<{ message: string }> {
    const { currentPassword, newPassword } = dto;

    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'email', 'phoneNumber', 'password'],
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (!(await bcrypt.compare(currentPassword, user.password))) {
      throw new BadRequestException('Current password is incorrect');
    }

    if (await bcrypt.compare(newPassword, user.password)) {
      throw new BadRequestException(
        'New password must be different from current password',
      );
    }

    const hashed = await bcrypt.hash(newPassword, this.config.bcryptRounds);

    await this.userRepository.update({ id: userId }, { password: hashed });

    // A password change must terminate every other session — otherwise a
    // compromised session survives the user's remediation attempt.
    await this.invalidateAllSessions(
      userId,
      RefreshTokenRevokeReason.PASSWORD_CHANGED,
    );

    return {
      message:
        'Password changed successfully. All sessions have been signed out.',
    };
  }

  // ===========================================================================
  // Forgot / reset password
  // ===========================================================================

  /**
   * Always returns the same message and does the same amount of work whether
   * or not the address exists, so it cannot be used to test which emails are
   * registered.
   */
  async forgotPassword(
    dto: ForgotPasswordDto,
    ctx: RequestContext = {},
  ): Promise<{ message: string }> {
    const genericResponse = {
      message: 'If that email exists, a password reset link has been sent.',
    };

    const user = await this.userRepository.findOne({
      where: { email: dto.email.toLowerCase().trim() },
    });

    if (!user) {
      // Spend comparable time to the real path so the response time doesn't
      // distinguish the two.
      await this.burnTimingDecoy(dto.email);
      return genericResponse;
    }

    // Invalidate any outstanding reset tokens so only the newest link works.
    await this.userTokens.update(
      {
        userId: user.id,
        type: UserTokenType.PASSWORD_RESET,
        consumedAt: IsNull(),
      },
      { consumedAt: new Date() },
    );

    const rawToken = this.tokenService.generateOpaqueToken();

    await this.userTokens.save(
      this.userTokens.create({
        userId: user.id,
        type: UserTokenType.PASSWORD_RESET,
        // Only the digest is stored — a database dump cannot be turned into
        // working reset links.
        tokenHash: this.hashUserToken(rawToken),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        requestIp: ctx.ipAddress ?? null,
      }),
    );

    // Fire-and-forget: awaiting the (throttled, retrying) mail queue made the
    // existing-account path measurably slower than the unknown-account path,
    // which re-opens the enumeration timing channel. Never surface mail
    // failures here either.
    void this.emailService
      .sendPasswordResetEmail(dto.email, rawToken)
      .catch((error: unknown) => {
        this.logger.error(
          `Failed to send password reset email for user ${user.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      });

    return genericResponse;
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const { token, newPassword } = dto;
    const tokenHash = this.hashUserToken(token);

    const record = await this.userTokens.findOne({
      where: { type: UserTokenType.PASSWORD_RESET, tokenHash },
    });

    // Identical error for missing / consumed / expired, so a caller cannot
    // distinguish "wrong token" from "already used".
    if (!record || !record.isUsable()) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const hashed = await bcrypt.hash(newPassword, this.config.bcryptRounds);

    await this.dataSource.transaction(async (manager) => {
      // Consume the token inside the transaction and only if still unconsumed,
      // so two concurrent redemptions cannot both succeed.
      const consumed = await manager
        .getRepository(UserToken)
        .createQueryBuilder()
        .update(UserToken)
        .set({ consumedAt: new Date() })
        .where('id = :id', { id: record.id })
        .andWhere('"consumedAt" IS NULL')
        .execute();

      if ((consumed.affected ?? 0) === 0) {
        throw new BadRequestException('Invalid or expired reset token');
      }

      await manager
        .getRepository(User)
        .update({ id: record.userId }, { password: hashed });

      // Resetting a password is a remediation action: clear any lockout and
      // bump tokenVersion so existing access tokens die immediately.
      await manager
        .getRepository(User)
        .createQueryBuilder()
        .update(User)
        .set({
          tokenVersion: () => '"tokenVersion" + 1',
          failedLoginAttempts: 0,
          lockedUntil: null,
        })
        .where('id = :id', { id: record.userId })
        .execute();

      await this.tokenService.revokeAllForUser(
        record.userId,
        RefreshTokenRevokeReason.PASSWORD_CHANGED,
        manager,
      );
    });

    return {
      message:
        'Password has been reset successfully. Please sign in with your new password.',
    };
  }

  // ===========================================================================
  // Email verification
  // ===========================================================================

  async sendVerificationEmail(user: User): Promise<void> {
    if (!user.email || user.isEmailVerified()) return;

    await this.userTokens.update(
      {
        userId: user.id,
        type: UserTokenType.EMAIL_VERIFICATION,
        consumedAt: IsNull(),
      },
      { consumedAt: new Date() },
    );

    const rawToken = this.tokenService.generateOpaqueToken();

    await this.userTokens.save(
      this.userTokens.create({
        userId: user.id,
        type: UserTokenType.EMAIL_VERIFICATION,
        tokenHash: this.hashUserToken(rawToken),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      }),
    );

    await this.emailService.sendEmailVerification(user.email, rawToken);
  }

  async resendVerification(userId: string): Promise<{ message: string }> {
    const user = await this.usersService.findById(userId);
    try {
      await this.sendVerificationEmail(user);
    } catch (error: unknown) {
      this.logger.error(
        `Failed to resend verification for user ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    return {
      message: 'If your address needs verification, a new link has been sent.',
    };
  }

  async verifyEmail(token: string): Promise<{ message: string }> {
    const tokenHash = this.hashUserToken(token);

    const record = await this.userTokens.findOne({
      where: { type: UserTokenType.EMAIL_VERIFICATION, tokenHash },
    });

    if (!record || !record.isUsable()) {
      throw new BadRequestException('Invalid or expired verification token');
    }

    await this.dataSource.transaction(async (manager) => {
      const consumed = await manager
        .getRepository(UserToken)
        .createQueryBuilder()
        .update(UserToken)
        .set({ consumedAt: new Date() })
        .where('id = :id', { id: record.id })
        .andWhere('"consumedAt" IS NULL')
        .execute();

      if ((consumed.affected ?? 0) === 0) {
        throw new BadRequestException('Invalid or expired verification token');
      }

      await manager
        .getRepository(User)
        .update({ id: record.userId }, { emailVerifiedAt: new Date() });
    });

    return { message: 'Email verified successfully' };
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /**
   * Loads a user by email or phone *including* the columns marked
   * `select: false` that the password check needs.
   */
  private async findUserForAuth(identifier: string): Promise<User | null> {
    const trimmed = identifier.trim();
    const isEmail = trimmed.includes('@');

    const qb = this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.roles', 'roles')
      .addSelect([
        'user.password',
        'user.failedLoginAttempts',
        'user.lockedUntil',
      ]);

    if (isEmail) {
      qb.where('user.email = :identifier', {
        identifier: trimmed.toLowerCase(),
      });
    } else {
      // "+91 98765 43210", "0091..." and "+919876543210" all find the same
      // account; the raw input is also tried for rows stored before
      // normalisation.
      const phones = phoneLookupCandidates(trimmed);
      qb.where('user.phoneNumber IN (:...phones)', {
        phones: phones.length ? phones : [trimmed],
      });
    }

    return qb.getOne();
  }

  private hashUserToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  /**
   * Constant-time string comparison for any place a secret is compared to a
   * caller-supplied value. Exposed for reuse by the payments webhook code.
   */
  static safeCompare(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    // timingSafeEqual throws on length mismatch, which would itself leak
    // length; hash both sides to a fixed width first.
    const hashA = createHash('sha256').update(bufA).digest();
    const hashB = createHash('sha256').update(bufB).digest();
    return timingSafeEqual(hashA, hashB);
  }

  /** Used by JwtStrategy to confirm a token's version is still current. */
  async validateUser(userId: string): Promise<User> {
    return this.usersService.findById(userId);
  }

  /** Issues a pair for an already-authenticated user (used by tests/seeds). */
  async issueTokensFor(
    user: User,
    ctx: RequestContext = {},
  ): Promise<IssuedTokens> {
    return this.tokenService.issueNewSession(user, ctx);
  }
}
