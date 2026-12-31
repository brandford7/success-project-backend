import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToMany,
  JoinTable,
  Index,
  OneToMany,
} from 'typeorm';
import { Exclude } from 'class-transformer';
import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import { Role } from '../../role/entities/role.entity';
import type { Subscription } from '../../subscriptions/entities/subscription.entity';
import { normalizePhone } from '../../common/phone';
import {
  hasVipAccess,
  type VipAccessSnapshot,
} from '../../subscriptions/entitlement';

@Entity('users')
// Partial index supporting the VIP-expiry sweep: it only has to visit rows
// that are actually flagged VIP, instead of scanning the whole users table.
@Index('idx_users_vip_expiry', ['vipExpiresAt'], { where: '"isVip" = true' })
@Index('idx_users_created_at', ['createdAt'])
export class User {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ApiProperty({ nullable: true, example: 'user@example.com' })
  // Trigram GIN index (migration PerformanceIndexes): serves the admin
  // ILIKE '%term%' search. synchronize:false - created by migration only
  // (needs the pg_trgm extension), so schema diffing neither drops nor re-adds it.
  @Index('idx_users_email_trgm', { synchronize: false })
  @Column({ type: 'varchar', unique: true, nullable: true })
  email!: string | null;

  @ApiProperty({ nullable: true, example: '+233201234567' })
  @Index('idx_users_phone_trgm', { synchronize: false })
  @Column({ type: 'varchar', unique: true, nullable: true })
  phoneNumber!: string | null;

  /**
   * bcrypt hash.
   *
   * `select: false` is the important part: TypeORM omits this column from
   * every `find*` call unless a query asks for it by name. Previously the
   * hash was loaded on every user read and leaked wholesale by endpoints that
   * returned the raw entity (`GET /users/me`, and `Tip.createdBy` on the
   * *public* tips feed). Excluding it at the data layer means even a careless
   * `return user` cannot disclose it.
   */
  @ApiHideProperty()
  @Exclude()
  @Column({ type: 'varchar', select: false })
  password!: string;

  @ApiProperty({ type: () => Role, isArray: true })
  @ManyToMany(() => Role, (role) => role.users, { eager: true })
  @JoinTable({
    name: 'user_roles',
    joinColumn: { name: 'user_id', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'role_id', referencedColumnName: 'id' },
  })
  roles!: Role[];

  /**
   * Monotonic counter embedded in every issued access token as the `tv` claim.
   *
   * Bumping it immediately invalidates every outstanding access token for this
   * user without needing a blocklist. Password change, password reset, logout
   * of all devices and admin lockout all bump it.
   */
  @ApiHideProperty()
  @Exclude()
  @Column({ type: 'int', default: 0 })
  tokenVersion!: number;

  // --- email verification ----------------------------------------------------

  @ApiProperty({ nullable: true, description: 'Null until email is verified' })
  @Column({ type: 'timestamptz', nullable: true })
  emailVerifiedAt!: Date | null;

  /**
   * An email the user asked to add or switch to, waiting for its link to be
   * clicked. Not a sign-in identifier and not unique: uniqueness is checked
   * when the change is requested and again when it is verified. The current
   * `email` keeps working until then.
   */
  @ApiProperty({
    nullable: true,
    description: 'Email waiting for verification',
  })
  @Column({ type: 'varchar', nullable: true })
  pendingEmail!: string | null;

  // --- contact phone (added from the profile) ---------------------------------

  /**
   * A phone number added from the profile, in E.164. Deliberately NOT unique
   * and never used to sign in: it is not verified, so it must not reserve the
   * number or block its real owner from registering with it.
   */
  @ApiProperty({ nullable: true, example: '+233201234567' })
  @Column({ type: 'varchar', nullable: true })
  contactPhone!: string | null;

  /** Kept for the later WhatsApp code step; always null for now. */
  @ApiProperty({ nullable: true })
  @Column({ type: 'timestamptz', nullable: true })
  contactPhoneVerifiedAt!: Date | null;

  // --- brute-force protection ------------------------------------------------

  /**
   * Consecutive failed logins. Reset to 0 on success. Drives the progressive
   * backoff in {@link lockedUntil}.
   */
  @ApiHideProperty()
  @Exclude()
  @Column({ type: 'int', default: 0, select: false })
  failedLoginAttempts!: number;

  @ApiHideProperty()
  @Exclude()
  @Column({ type: 'timestamptz', nullable: true, select: false })
  lockedUntil!: Date | null;

  @ApiProperty({ nullable: true })
  @Column({ type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null;

  // --- VIP (denormalised entitlement cache) ----------------------------------

  /**
   * Denormalised mirror of "has an active subscription right now".
   *
   * The authoritative record is the `subscriptions` table; this pair is kept
   * in sync by SubscriptionsService inside the same transaction that mutates a
   * subscription. It is retained because (a) the deployed frontend reads
   * `user.isVip` / `user.vipExpiresAt` directly and (b) it makes the
   * entitlement check on every VIP request a single indexed column read
   * instead of a join.
   */
  @ApiProperty({ description: 'True while a subscription is active' })
  @Column({ type: 'boolean', default: false })
  isVip!: boolean;

  @ApiProperty({ nullable: true, description: 'Current period end' })
  @Column({ type: 'timestamptz', nullable: true })
  vipExpiresAt!: Date | null;

  /**
   * Not a column. The live subscription (active / past_due) loaded by the
   * per-request auth lookup; drives hasActiveVip(). undefined = not loaded.
   */
  @ApiHideProperty()
  vipAccess?: VipAccessSnapshot | null;

  /** Not a column. Refresh-token family of the access token in use (sid claim). */
  @ApiHideProperty()
  sessionId?: string;

  @ApiHideProperty()
  @OneToMany('Subscription', 'user')
  subscriptions!: Subscription[];

  @ApiProperty()
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @ApiProperty()
  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  // --- instance helpers ------------------------------------------------------

  hasRole(roleName: string): boolean {
    return (this.roles ?? []).some((role) => role.name === roleName);
  }

  isAdmin(): boolean {
    return this.hasRole('admin');
  }

  /**
   * Entitlement check. Both flags must agree, so a stale `isVip = true` with a
   * past expiry (or a null expiry) never grants access.
   */
  /** VIP entitlement: see subscriptions/entitlement.ts (includes past_due in grace). */
  hasActiveVip(): boolean {
    return hasVipAccess(this);
  }

  isLocked(): boolean {
    return !!this.lockedUntil && new Date() < new Date(this.lockedUntil);
  }

  isEmailVerified(): boolean {
    return this.emailVerifiedAt !== null;
  }

  getRoleNames(): string[] {
    return (this.roles ?? []).map((role) => role.name);
  }

  getDisplayName(): string {
    return this.email || this.phoneNumber || 'Unknown User';
  }

  // --- static utilities ------------------------------------------------------

  static validatePasswordStrength(password: string): boolean {
    const minLength = 8;
    const hasUpperCase = /[A-Z]/.test(password);
    const hasLowerCase = /[a-z]/.test(password);
    const hasNumberOrSpecial = /[\d\W]/.test(password);

    return (
      password.length >= minLength &&
      hasUpperCase &&
      hasLowerCase &&
      hasNumberOrSpecial
    );
  }

  static normalizePhoneNumber(phone: string): string {
    const e164 = normalizePhone(phone);
    if (e164) return e164;
    let normalized = phone.replace(/[\s\-()]/g, '');
    if (!normalized.startsWith('+')) {
      normalized = '+' + normalized;
    }
    return normalized;
  }

  static normalizeEmail(email: string): string {
    return email.toLowerCase().trim();
  }
}
