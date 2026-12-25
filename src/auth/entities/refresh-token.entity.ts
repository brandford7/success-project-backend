import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

export enum RefreshTokenRevokeReason {
  /** Normal rotation: this token was exchanged for a successor. */
  ROTATED = 'rotated',
  /** User logged out this device. */
  LOGOUT = 'logout',
  /** User (or admin) revoked every session. */
  LOGOUT_ALL = 'logout_all',
  /** Password changed or reset — all sessions dropped. */
  PASSWORD_CHANGED = 'password_changed',
  /**
   * An already-rotated token was presented again. Treated as theft: the whole
   * family is revoked, not just this token.
   */
  REUSE_DETECTED = 'reuse_detected',
  /** Collateral revocation because a sibling in the family was reused. */
  FAMILY_REVOKED = 'family_revoked',
  /** Administrative action against the account. */
  ADMIN_REVOKED = 'admin_revoked',
}

/**
 * One row per issued refresh token — effectively the session table.
 *
 * Design notes:
 *
 * - **Hashed at rest.** Only a SHA-256 digest of the token is stored. A
 *   database disclosure therefore does not yield usable session credentials.
 *   (SHA-256 rather than bcrypt is correct here: the token is 256 bits of
 *   CSPRNG output, so it has no guessable structure to slow-hash, and lookup
 *   must be an indexed single-row read rather than a scan-and-compare.)
 *
 * - **Single use.** Presenting a token rotates it: the old row is marked
 *   revoked and points at its successor via {@link replacedById}.
 *
 * - **Family-based theft detection.** All tokens descended from one login
 *   share a {@link familyId}. Presenting an already-rotated token means two
 *   parties hold the same credential, so the entire family is revoked and the
 *   user must re-authenticate.
 */
@Entity('refresh_tokens')
// Lookup path for the refresh flow: hash is unique, so this is a single-row
// index hit rather than a table scan.
@Index('idx_refresh_tokens_hash', ['tokenHash'], { unique: true })
// Supports "revoke the whole family" and "list my sessions".
@Index('idx_refresh_tokens_family', ['familyId'])
@Index('idx_refresh_tokens_user_active', ['userId', 'revokedAt'])
// Supports the expired-token cleanup job.
@Index('idx_refresh_tokens_expires', ['expiresAt'])
export class RefreshToken {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  /**
   * SHA-256 hex digest of the opaque token. The raw token exists only in the
   * HTTP response that issued it.
   */
  @Column({ type: 'varchar', length: 64 })
  tokenHash!: string;

  /**
   * Shared by every token rotated from the same original login. Revoking a
   * family logs out exactly one device lineage.
   */
  @Column({ type: 'uuid' })
  familyId!: string;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;

  /** Null while the token is live. */
  @Column({ type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({
    type: 'enum',
    enum: RefreshTokenRevokeReason,
    nullable: true,
  })
  revokedReason!: RefreshTokenRevokeReason | null;

  /** The token this one was rotated into. Builds an auditable chain. */
  @Column({ type: 'uuid', nullable: true })
  replacedById!: string | null;

  // --- device metadata, for the session list --------------------------------

  @Column({ type: 'varchar', length: 300, nullable: true })
  userAgent!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ipAddress!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;

  // --- helpers ---------------------------------------------------------------

  isExpired(now: Date = new Date()): boolean {
    return now >= new Date(this.expiresAt);
  }

  isRevoked(): boolean {
    return this.revokedAt !== null;
  }

  isUsable(now: Date = new Date()): boolean {
    return !this.isRevoked() && !this.isExpired(now);
  }
}
