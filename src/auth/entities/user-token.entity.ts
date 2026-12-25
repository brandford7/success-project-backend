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

export enum UserTokenType {
  PASSWORD_RESET = 'password_reset',
  EMAIL_VERIFICATION = 'email_verification',
}

/**
 * Single-use, hashed, expiring tokens for out-of-band flows (password reset
 * and email verification).
 *
 * Replaces the previous `users.resetPasswordToken` / `resetPasswordExpires`
 * columns. Advantages of a dedicated table:
 *
 * - Only a SHA-256 digest is persisted, so the raw token in the user's inbox
 *   is not recoverable from a database dump.
 * - {@link consumedAt} makes redemption genuinely single-use and auditable —
 *   the old implementation nulled the column, destroying the evidence.
 * - Issuance is rate-limitable and inspectable per user and per type.
 */
@Entity('user_tokens')
// The redemption path looks up by (type, hash); unique prevents duplicates and
// makes the read a single-row index hit.
@Index('idx_user_tokens_type_hash', ['type', 'tokenHash'], { unique: true })
// Supports "invalidate this user's outstanding tokens of type X".
@Index('idx_user_tokens_user_type', ['userId', 'type'])
@Index('idx_user_tokens_expires', ['expiresAt'])
export class UserToken {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'enum', enum: UserTokenType })
  type!: UserTokenType;

  /** SHA-256 hex digest of the token that was emailed to the user. */
  @Column({ type: 'varchar', length: 64 })
  tokenHash!: string;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;

  /** Set on redemption. A non-null value makes the token unusable forever. */
  @Column({ type: 'timestamptz', nullable: true })
  consumedAt!: Date | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  requestIp!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  isUsable(now: Date = new Date()): boolean {
    return this.consumedAt === null && now < new Date(this.expiresAt);
  }
}
