import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../users/entities/user.entity';
import { Plan } from './plan.entity';
import { PaymentGateway } from '../../payments/enums/payment-gateway.enum';

export enum SubscriptionStatus {
  ACTIVE = 'active',
  PAST_DUE = 'past_due',
  CANCELLED = 'cancelled',
  EXPIRED = 'expired',
}

/**
 * The single source of truth for a user's VIP entitlement.
 *
 * `users.isVip` / `users.vipExpiresAt` remain as a denormalised cache for
 * backward compatibility with the deployed frontend, but every write to that
 * cache is driven from a change here (see SubscriptionsService), inside the
 * same transaction. Guards and services should prefer reading
 * `user.hasActiveVip()` for request-path checks (cheap, no join) and only
 * query this table when they need history, gateway refs, or lifecycle state.
 */
@Entity('subscriptions')
@Index('idx_subscriptions_user_status', ['userId', 'status'])
// Drives the renewal-reminder and expiry crons: "find rows crossing a date
// boundary while active" without scanning cancelled/expired history.
@Index('idx_subscriptions_period_end', ['currentPeriodEnd'], {
  where: "status IN ('active', 'past_due')",
})
// Push "your VIP expired" retry scan: expired rows inside the 24h window,
// without walking the (large, ever-growing) expired history.
@Index('idx_subscriptions_expired_grace', ['graceEndsAt'], {
  where: "status = 'expired'",
})
@Index('idx_subscriptions_gateway_ref', ['gateway', 'gatewayReference'])
// At most ONE live (active / past_due) subscription per user. Enforced in the
// database so no code path or race can create two.
@Index('uq_subscriptions_one_live_per_user', ['userId'], {
  unique: true,
  where: "status IN ('active', 'past_due')",
})
export class Subscription {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'uuid' })
  planId!: string;

  @ManyToOne(() => Plan, { eager: true })
  @JoinColumn({ name: 'planId' })
  plan!: Plan;

  @ApiProperty({ enum: SubscriptionStatus })
  @Column({
    type: 'enum',
    enum: SubscriptionStatus,
    default: SubscriptionStatus.ACTIVE,
  })
  status!: SubscriptionStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  @Column({ type: 'timestamptz' })
  currentPeriodStart!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  @Column({ type: 'timestamptz' })
  currentPeriodEnd!: Date;

  /** End of the post-expiry grace window during which status is PAST_DUE. */
  @Column({ type: 'timestamptz', nullable: true })
  graceEndsAt!: Date | null;

  @ApiProperty()
  @Column({ type: 'boolean', default: false })
  autoRenew!: boolean;

  @ApiProperty({ enum: PaymentGateway })
  @Column({ type: 'enum', enum: PaymentGateway })
  gateway!: PaymentGateway;

  /** The gateway's reference/charge id for the transaction that started/renewed this period. */
  @Column({ type: 'varchar', length: 128, nullable: true })
  gatewayReference!: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  gatewayCustomerId!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  /** Admin grants/revokes keep a reason here for the audit trail. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  adminNote!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  isActiveNow(now: Date = new Date()): boolean {
    return (
      (this.status === SubscriptionStatus.ACTIVE ||
        this.status === SubscriptionStatus.PAST_DUE) &&
      now < new Date(this.graceEndsAt ?? this.currentPeriodEnd)
    );
  }
}
