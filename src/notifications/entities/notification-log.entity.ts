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

export enum NotificationType {
  KICKOFF_REMINDER = 'kickoff_reminder',
  PREDICTION_SETTLED = 'prediction_settled',
  STREAK_AT_RISK = 'streak_at_risk',
  VIP_EXPIRING = 'vip_expiring',
  VIP_EXPIRED = 'vip_expired',
  NEW_VIP_TIPS = 'new_vip_tips',
  NEW_FREE_TIPS = 'new_free_tips',
  TEST = 'test',
}

export enum NotificationStatus {
  /** Claimed, delivery in progress (or the process died mid-send). */
  PENDING = 'pending',
  SENT = 'sent',
  FAILED = 'failed',
}

/**
 * Dedupe + audit trail. A row is *claimed* (unique `dedupeKey`) before any
 * push is sent, which is what makes triggers idempotent across cron ticks and
 * across multiple API instances: whoever inserts the row first sends, everyone
 * else sees a conflict and skips. Contains no payload text and no endpoints.
 */
@Entity('notification_log')
@Index('uq_notification_log_dedupe_key', ['dedupeKey'], { unique: true })
@Index('idx_notification_log_user_created', ['userId', 'createdAt'])
// Retention pruning + per-type rate limiting (test pushes per hour).
@Index('idx_notification_log_type_created', ['type', 'createdAt'])
export class NotificationLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'enum', enum: NotificationType })
  type!: NotificationType;

  @Column({ type: 'varchar', length: 200 })
  dedupeKey!: string;

  @Column({
    type: 'enum',
    enum: NotificationStatus,
    default: NotificationStatus.PENDING,
  })
  status!: NotificationStatus;

  /** Delivery attempts for this key (a FAILED key may be retried a bounded number of times). */
  @Column({ type: 'int', default: 1 })
  attempts!: number;

  /** Devices reached on the last attempt. */
  @Column({ type: 'int', default: 0 })
  delivered!: number;

  /** Audit context for admin broadcasts: `{ actorUserId, batchId }`. No PII. */
  @Column({ type: 'jsonb', nullable: true })
  meta!: Record<string, unknown> | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
