import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../users/entities/user.entity';
import { Plan } from './plan.entity';
import { Subscription } from './subscription.entity';
import { PaymentGateway } from '../../payments/enums/payment-gateway.enum';

export enum TransactionStatus {
  PENDING = 'pending',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
  REFUNDED = 'refunded',
}

/**
 * Append-only payment ledger.
 *
 * Rows are never updated in place once SUCCEEDED/FAILED — a status
 * transition is recorded as a new fact via {@link previousStatus}, so the
 * full history of a gateway reference is reconstructable from this table
 * alone. This is also the idempotency boundary for webhooks: the unique
 * index on (gateway, gatewayReference) makes "has this charge already been
 * processed" a single indexed lookup, and lets `INSERT ... ON CONFLICT DO
 * NOTHING` be used as an atomic dedupe guard under concurrent webhook
 * deliveries.
 */
@Entity('transactions')
@Index('idx_transactions_gateway_ref', ['gateway', 'gatewayReference'], {
  unique: true,
})
@Index('idx_transactions_user', ['userId', 'createdAt'])
export class Transaction {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  // RESTRICT: a payment ledger must outlive any attempt to delete its user.
  @ManyToOne(() => User, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'uuid', nullable: true })
  planId!: string | null;

  @ManyToOne(() => Plan, { nullable: true })
  @JoinColumn({ name: 'planId' })
  plan!: Plan | null;

  @Column({ type: 'uuid', nullable: true })
  subscriptionId!: string | null;

  @ManyToOne(() => Subscription, { nullable: true })
  @JoinColumn({ name: 'subscriptionId' })
  subscription!: Subscription | null;

  @ApiProperty({ enum: PaymentGateway })
  @Column({ type: 'enum', enum: PaymentGateway })
  gateway!: PaymentGateway;

  /** The gateway's own charge/invoice/reference id. Idempotency key half 2. */
  @Column({ type: 'varchar', length: 128 })
  gatewayReference!: string;

  @ApiProperty({ enum: TransactionStatus })
  @Column({
    type: 'enum',
    enum: TransactionStatus,
    default: TransactionStatus.PENDING,
  })
  status!: TransactionStatus;

  /**
   * Server-derived expected charge, in minor units — computed from the plan
   * BEFORE calling the gateway. Compared against what the gateway reports
   * paid; a mismatch fails verification rather than granting access. Never
   * taken from client input.
   */
  @Column({ type: 'int' })
  expectedAmountMinor!: number;

  /** What the gateway actually reports as paid, once known. */
  @Column({ type: 'int', nullable: true })
  paidAmountMinor!: number | null;

  @Column({ type: 'varchar', length: 3 })
  currency!: string;

  /** Raw gateway payload for support/debugging. Card numbers are never here. */
  @Column({ type: 'jsonb', nullable: true })
  gatewayMetadata!: Record<string, unknown> | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  verifiedAt!: Date | null;
}
