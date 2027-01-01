import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/**
 * Per-user notification preferences (one row, created lazily on first write;
 * reads fall back to these same defaults when no row exists).
 *
 * Opt-in happens at the *subscription* level (the browser permission prompt +
 * POST /notifications/subscribe); these flags then choose which categories a
 * subscribed user receives.
 */
@Entity('notification_preferences')
export class NotificationPreferences {
  @PrimaryColumn('uuid')
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'boolean', default: true })
  kickoffReminders!: boolean;

  @Column({ type: 'boolean', default: true })
  predictionSettled!: boolean;

  @Column({ type: 'boolean', default: true })
  streakAtRisk!: boolean;

  @Column({ type: 'boolean', default: true })
  vipExpiry!: boolean;

  @Column({ type: 'boolean', default: true })
  newVipTips!: boolean;

  /** Automatic "new free tips are up" alerts (migration NewTipAlerts). */
  @Column({ type: 'boolean', default: true })
  newFreeTips!: boolean;

  @Column({ type: 'boolean', default: true })
  quietHoursEnabled!: boolean;

  /** Local hour (0-23) at which quiet hours begin. Window may wrap midnight. */
  @Column({ type: 'smallint', default: 22 })
  quietHoursStart!: number;

  /** Local hour (0-23) at which quiet hours end. */
  @Column({ type: 'smallint', default: 8 })
  quietHoursEnd!: number;

  /** IANA zone used to evaluate quiet hours and local-evening nudges. */
  @Column({ type: 'varchar', length: 64, default: 'UTC' })
  timezone!: string;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}

export const DEFAULT_PREFERENCES = {
  kickoffReminders: true,
  predictionSettled: true,
  streakAtRisk: true,
  vipExpiry: true,
  newVipTips: true,
  newFreeTips: true,
  quietHoursEnabled: true,
  quietHoursStart: 22,
  quietHoursEnd: 8,
  timezone: 'UTC',
} as const;
