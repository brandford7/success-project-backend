import {
  Injectable,
  Logger,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, LessThan, Repository } from 'typeorm';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { AppConfigService } from '../config/app-config.service';
import { User } from '../users/entities/user.entity';
import {
  AUTH_ROLES_LATERAL_SQL,
  AUTH_VIP_LATERAL_SQL,
  authUserColumnsSql,
  toAuthUser,
} from '../users/auth-user.mapper';
import {
  RefreshToken,
  RefreshTokenRevokeReason,
} from './entities/refresh-token.entity';

/** Claims carried by an access token. */
export interface AccessTokenPayload {
  sub: string;
  email: string | null;
  phoneNumber: string | null;
  roles: string[];
  /** Token version — must match `users.tokenVersion` or the token is stale. */
  tv: number;
  /** Session (refresh-token family) this access token belongs to; marks "this device". */
  sid?: string;
  iss?: string;
  aud?: string;
  iat?: number;
  exp?: number;
}

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  /** Access-token lifetime in seconds, for client-side refresh scheduling. */
  expiresIn: number;
}

export interface RequestContext {
  userAgent?: string | null;
  ipAddress?: string | null;
}

/**
 * Owns the full lifecycle of access and refresh tokens.
 *
 * Refresh tokens are opaque random strings (never JWTs) so that revocation is
 * authoritative: there is no way to honour a token that is not present and
 * live in the database.
 */
@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    @InjectRepository(RefreshToken)
    private readonly refreshTokens: Repository<RefreshToken>,
    private readonly jwtService: JwtService,
    private readonly config: AppConfigService,
    private readonly dataSource: DataSource,
  ) {}

  // ---------------------------------------------------------------------------
  // Hashing
  // ---------------------------------------------------------------------------

  /**
   * SHA-256 of an opaque token.
   *
   * Appropriate (rather than bcrypt) because the input is 256 bits of CSPRNG
   * output: there is no low-entropy guess space for an attacker to iterate, so
   * a deliberately slow hash buys nothing, while a fast deterministic digest
   * lets the refresh lookup be a unique-index read instead of a table scan.
   */
  hashToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  /** 256 bits of CSPRNG entropy, URL-safe. */
  generateOpaqueToken(): string {
    return randomBytes(32).toString('base64url');
  }

  // ---------------------------------------------------------------------------
  // Access tokens
  // ---------------------------------------------------------------------------

  signAccessToken(user: User, sessionId?: string): string {
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      phoneNumber: user.phoneNumber,
      roles: user.getRoleNames(),
      tv: user.tokenVersion ?? 0,
      ...(sessionId ? { sid: sessionId } : {}),
    };

    return this.jwtService.sign(payload, {
      secret: this.config.jwtSecret,
      // Pass seconds (a plain number), not the raw "15m" string: jsonwebtoken
      // types `expiresIn` as `number | StringValue`, a template-literal type
      // our validated-but-plain `string` config value can't satisfy
      // statically. Seconds are unambiguous and always valid.
      expiresIn: this.accessTtlSeconds,
      issuer: this.config.jwtIssuer,
      audience: this.config.jwtAudience,
    });
  }

  /** Access TTL in seconds, parsed from the `15m` / `2h` / `900` style value. */
  get accessTtlSeconds(): number {
    return parseDuration(this.config.jwtAccessTtl);
  }

  get refreshTtlSeconds(): number {
    return parseDuration(this.config.jwtRefreshTtl);
  }

  // ---------------------------------------------------------------------------
  // Issuing
  // ---------------------------------------------------------------------------

  /**
   * Issues a fresh access + refresh pair, starting a brand-new token family.
   * Called on login, registration and password reset — i.e. whenever the user
   * has just proved their identity directly.
   */
  async issueNewSession(
    user: User,
    ctx: RequestContext = {},
  ): Promise<IssuedTokens> {
    const familyId = randomUUID();
    return this.issue(user, familyId, ctx);
  }

  private async issue(
    user: User,
    familyId: string,
    ctx: RequestContext,
    manager = this.refreshTokens.manager,
  ): Promise<IssuedTokens> {
    const raw = this.generateOpaqueToken();
    const repo = manager.getRepository(RefreshToken);

    await repo.save(
      repo.create({
        userId: user.id,
        tokenHash: this.hashToken(raw),
        familyId,
        expiresAt: new Date(Date.now() + this.refreshTtlSeconds * 1000),
        userAgent: truncate(ctx.userAgent, 300),
        ipAddress: truncate(ctx.ipAddress, 64),
      }),
    );

    return {
      accessToken: this.signAccessToken(user, familyId),
      refreshToken: raw,
      expiresIn: this.accessTtlSeconds,
    };
  }

  // ---------------------------------------------------------------------------
  // Rotation
  // ---------------------------------------------------------------------------

  /**
   * Exchanges a refresh token for a new pair.
   *
   * Runs in a transaction and locks the token row (SELECT ... FOR UPDATE), so
   * two concurrent refreshes with the same token cannot both succeed - the
   * second blocks on the lock, then re-reads the row as already spent and is
   * treated as reuse. (It used to run SERIALIZABLE on top of the row lock; that
   * added nothing for same-token races and made rotations of *different*
   * tokens abort each other with serialization failures under load.)
   *
   * @throws UnauthorizedException for unknown/expired tokens.
   * @throws ForbiddenException when reuse is detected (family revoked).
   */
  async rotate(
    rawToken: string,
    ctx: RequestContext = {},
  ): Promise<{ tokens: IssuedTokens; user: User }> {
    const tokenHash = this.hashToken(rawToken);

    const outcome = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(RefreshToken);

      // Round trips are the scarce resource here (each rotation holds a pooled
      // connection for its whole transaction), so this is 5 statements:
      // BEGIN, share-lock user, lock token + read user/roles, one CTE that
      // inserts the successor and retires the old row, COMMIT.
      //
      // Lock order is always user row -> token rows (the same order as
      // AuthService.invalidateAllSessions, which bumps the user row first and
      // then revokes tokens). A shared lock on the user row makes a concurrent
      // logout-all / password change / reset wait for this rotation to commit,
      // so its revoke-all statement then SEES the successor token and revokes
      // it. Without it, the revoke-all UPDATE (READ COMMITTED) skips the
      // not-yet-visible successor and the "logged out" session survives with a
      // live refresh token. The user id is derived from the token hash inside
      // the same statement (no separate probe round trip).
      await manager.query(
        `SELECT 1 FROM "users"
          WHERE "id" = (SELECT "userId" FROM "refresh_tokens" WHERE "tokenHash" = $1)
            FOR SHARE`,
        [tokenHash],
      );

      // Row lock on the token (FOR UPDATE OF rt only): serialises concurrent
      // attempts to spend the same token; the second blocks here, then reads
      // the row as already spent. The user and roles ride along in the same
      // statement.
      const rows: Array<Record<string, unknown>> = await manager.query(
        `SELECT rt."id", rt."userId", rt."familyId", rt."expiresAt",
                rt."revokedAt", rt."revokedReason",
                ${authUserColumnsSql('u', 'u_')}, rr."roles" AS "u_roles", sv."vip" AS "u_vip"
           FROM "refresh_tokens" rt
           LEFT JOIN "users" u ON u."id" = rt."userId"
           ${AUTH_ROLES_LATERAL_SQL}
           ${AUTH_VIP_LATERAL_SQL}
          WHERE rt."tokenHash" = $1
            FOR UPDATE OF rt`,
        [tokenHash],
      );
      const existing = rows[0];

      if (!existing) {
        // Unknown token: forged, or from an already-pruned family.
        throw new UnauthorizedException('Invalid refresh token');
      }
      const existingId = existing.id as string;
      const userId = existing.userId as string;
      const familyId = existing.familyId as string;

      // --- theft detection -------------------------------------------------
      if (existing.revokedAt !== null) {
        // Already spent (or revoked) yet presented again: two parties hold
        // the same credential, so drop the whole family. The revocation is
        // COMMITTED here and the error is thrown *after* the transaction —
        // throwing inside it would roll the revocation back.
        await this.revokeFamilyInternal(
          repo,
          familyId,
          existing.revokedReason === RefreshTokenRevokeReason.ROTATED
            ? RefreshTokenRevokeReason.REUSE_DETECTED
            : RefreshTokenRevokeReason.FAMILY_REVOKED,
        );
        return { reuse: true as const, userId, familyId };
      }

      if (new Date() >= new Date(existing.expiresAt as Date)) {
        throw new UnauthorizedException('Refresh token has expired');
      }

      if (existing.u_id === null || existing.u_id === undefined) {
        await repo.update(
          { id: existingId },
          {
            revokedAt: new Date(),
            revokedReason: RefreshTokenRevokeReason.ADMIN_REVOKED,
          },
        );
        return { invalid: true as const };
      }
      const user = toAuthUser(existing, 'u_');

      // (Login lockout is deliberately not applied to refresh: see JwtStrategy.)

      const raw = this.generateOpaqueToken();
      // One statement: insert the successor and retire the old row, pointing
      // it at the successor (replacedById) via the CTE's RETURNING id.
      await manager.query(
        `WITH ins AS (
           INSERT INTO "refresh_tokens"
             ("userId", "tokenHash", "familyId", "expiresAt", "userAgent", "ipAddress")
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING "id")
         UPDATE "refresh_tokens"
            SET "revokedAt" = now(),
                "revokedReason" = $8,
                "replacedById" = (SELECT "id" FROM ins),
                "lastUsedAt" = now()
          WHERE "id" = $7`,
        [
          userId,
          this.hashToken(raw),
          familyId,
          new Date(Date.now() + this.refreshTtlSeconds * 1000),
          truncate(ctx.userAgent, 300),
          truncate(ctx.ipAddress, 64),
          existingId,
          RefreshTokenRevokeReason.ROTATED,
        ],
      );

      const tokens: IssuedTokens = {
        accessToken: this.signAccessToken(user, familyId),
        refreshToken: raw,
        expiresIn: this.accessTtlSeconds,
      };
      return { tokens, user };
    });

    if ('reuse' in outcome) {
      this.logger.warn(
        `Refresh token reuse detected for user ${outcome.userId}; revoked token family ${outcome.familyId}`,
      );
      throw new ForbiddenException(
        'Refresh token reuse detected. All sessions for this device have been revoked; please sign in again.',
      );
    }
    if ('invalid' in outcome) {
      throw new UnauthorizedException('Invalid refresh token');
    }
    return outcome;
  }

  // ---------------------------------------------------------------------------
  // Revocation
  // ---------------------------------------------------------------------------

  /** Revokes a single live token (logout of the current device). */
  async revokeByRawToken(
    rawToken: string,
    reason: RefreshTokenRevokeReason = RefreshTokenRevokeReason.LOGOUT,
  ): Promise<boolean> {
    // `revokedAt: IsNull()` matters: with `undefined` TypeORM drops the
    // condition entirely, which would let a logout overwrite the
    // `reuse_detected` reason already recorded against a stolen token.
    const result = await this.refreshTokens.update(
      { tokenHash: this.hashToken(rawToken), revokedAt: IsNull() },
      { revokedAt: new Date(), revokedReason: reason },
    );
    return (result.affected ?? 0) > 0;
  }

  /** Revokes one session lineage by family id. */
  async revokeFamily(
    familyId: string,
    reason: RefreshTokenRevokeReason,
  ): Promise<number> {
    return this.revokeFamilyInternal(this.refreshTokens, familyId, reason);
  }

  private async revokeFamilyInternal(
    repo: Repository<RefreshToken>,
    familyId: string,
    reason: RefreshTokenRevokeReason,
  ): Promise<number> {
    const result = await repo
      .createQueryBuilder()
      .update(RefreshToken)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where('familyId = :familyId', { familyId })
      .andWhere('revokedAt IS NULL')
      .execute();
    return result.affected ?? 0;
  }

  /**
   * Revokes every live refresh token for a user.
   *
   * Note this only kills *refresh* tokens. Outstanding access tokens remain
   * cryptographically valid until they expire, which is why callers that need
   * immediate cutoff (password change, admin action) also bump
   * `users.tokenVersion` — see {@link AuthService.invalidateAllSessions}.
   */
  async revokeAllForUser(
    userId: string,
    reason: RefreshTokenRevokeReason,
    manager = this.refreshTokens.manager,
  ): Promise<number> {
    const result = await manager
      .createQueryBuilder()
      .update(RefreshToken)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where('userId = :userId', { userId })
      .andWhere('revokedAt IS NULL')
      .execute();
    return result.affected ?? 0;
  }

  // ---------------------------------------------------------------------------
  // Session listing
  // ---------------------------------------------------------------------------

  /** Live sessions for the device list. Never exposes token hashes. */
  async listActiveSessions(userId: string): Promise<RefreshToken[]> {
    return this.refreshTokens.find({
      where: { userId, revokedAt: IsNull() },
      order: { createdAt: 'DESC' },
      select: [
        'id',
        'familyId',
        'userAgent',
        'ipAddress',
        'createdAt',
        'lastUsedAt',
        'expiresAt',
      ],
      take: 100,
    });
  }

  /** Resolves the family of a raw token, so "this device" can be identified. */
  async findFamilyIdByRawToken(rawToken: string): Promise<string | null> {
    const row = await this.refreshTokens.findOne({
      where: { tokenHash: this.hashToken(rawToken) },
      select: ['familyId'],
    });
    return row?.familyId ?? null;
  }

  // ---------------------------------------------------------------------------
  // Housekeeping
  // ---------------------------------------------------------------------------

  /**
   * Deletes long-expired rows. Revoked-but-unexpired rows are deliberately
   * kept: they are what makes reuse detection possible.
   */
  async pruneExpired(olderThan: Date): Promise<number> {
    const result = await this.refreshTokens.delete({
      expiresAt: LessThan(olderThan),
    });
    return result.affected ?? 0;
  }
}

// -----------------------------------------------------------------------------
// helpers
// -----------------------------------------------------------------------------

/** Parses `900`, `15m`, `2h`, `30d` into seconds. */
export function parseDuration(value: string): number {
  const match = /^(\d+)\s*([smhd])?$/.exec(value.trim());
  if (!match) {
    throw new Error(
      `Invalid duration "${value}". Expected e.g. "900", "15m", "2h", "30d".`,
    );
  }
  const amount = Number(match[1]);
  switch (match[2]) {
    case 'm':
      return amount * 60;
    case 'h':
      return amount * 3600;
    case 'd':
      return amount * 86400;
    default:
      return amount;
  }
}

function truncate(
  value: string | null | undefined,
  max: number,
): string | null {
  if (!value) return null;
  return value.length > max ? value.slice(0, max) : value;
}
