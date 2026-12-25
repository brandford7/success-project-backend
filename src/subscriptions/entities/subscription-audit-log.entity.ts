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

export enum SubscriptionAuditAction {
  ADMIN_GRANT = 'admin_grant',
  ADMIN_EXTEND = 'admin_extend',
  ADMIN_REVOKE = 'admin_revoke',
  GATEWAY_ACTIVATE = 'gateway_activate',
  GATEWAY_RENEW = 'gateway_renew',
  USER_CANCEL = 'user_cancel',
  USER_REACTIVATE = 'user_reactivate',
  SYSTEM_EXPIRE = 'system_expire',
}

/**
 * Immutable audit trail for every subscription state change.
 *
 * Required explicitly by the mission brief for admin grant/revoke actions;
 * extended here to cover every lifecycle transition so "why does this user
 * have/not have VIP" is always answerable from data instead of guesswork.
 */
@Entity('subscription_audit_logs')
@Index('idx_sub_audit_user', ['userId', 'createdAt'])
export class SubscriptionAuditLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'uuid', nullable: true })
  subscriptionId!: string | null;

  @Column({ type: 'enum', enum: SubscriptionAuditAction })
  action!: SubscriptionAuditAction;

  /** Admin user id, when the action was admin-initiated. */
  @Column({ type: 'uuid', nullable: true })
  actorUserId!: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata!: Record<string, unknown> | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
