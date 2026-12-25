import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

export enum PointsSource {
  PREDICTION_SETTLED = 'prediction_settled',
  DAILY_LOGIN = 'daily_login',
  STREAK_BONUS = 'streak_bonus',
  BADGE_UNLOCK = 'badge_unlock',
  ADMIN_ADJUST = 'admin_adjust',
}

/**
 * Append-only points ledger — the audit trail a user's total is reconstructed
 * from (`SUM(points) WHERE userId = ...`), rather than trusting a running
 * counter no one can double-check.
 *
 * The idempotency guarantee for point awards lives here: `referenceId` is the
 * id of whatever caused the award (a prediction, a badge, a calendar day's
 * date string for daily login), and the unique index on
 * `(userId, source, referenceId)` means a second attempt to award for the
 * same cause is a constraint violation the settlement code treats as "already
 * done", not a duplicate credit.
 */
@Entity('points_ledger_entries')
@Unique('uq_points_ledger_idempotency', ['userId', 'source', 'referenceId'])
@Index('idx_points_ledger_user_created', ['userId', 'createdAt'])
// Weekly / monthly leaderboard rebuilds aggregate a recent createdAt window.
@Index('idx_points_ledger_created', ['createdAt'])
export class PointsLedgerEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'enum', enum: PointsSource })
  source!: PointsSource;

  /**
   * Null only for sources that are inherently one-off and manually invoked
   * (e.g. a one-time ADMIN_ADJUST with no natural key) — for every other
   * source this must be populated for the idempotency guarantee to hold.
   */
  @Column({ type: 'varchar', length: 100, nullable: true })
  referenceId!: string | null;

  /** Can be negative (e.g. an admin correction). */
  @Column({ type: 'int' })
  points!: number;

  @Column({ type: 'varchar', length: 255, nullable: true })
  description!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
