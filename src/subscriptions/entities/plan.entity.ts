import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';

export enum PlanInterval {
  DAY = 'day',
  MONTH = 'month',
  YEAR = 'year',
}

/**
 * A purchasable VIP plan.
 *
 * Replaces the hard-coded `VipDuration` enum + per-gateway `priceMap` that
 * used to live duplicated in each payment gateway file. Price is now looked
 * up server-side from this table (keyed by a stable `code`), which is what
 * makes it possible to never trust a client-supplied amount — see
 * SubscriptionsService.derivePriceForPlan.
 */
@Entity('plans')
@Index('idx_plans_active', ['isActive'])
export class Plan {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Stable machine key, e.g. "monthly", "annual". Never shown raw prices. */
  @ApiProperty({ example: 'monthly' })
  @Column({ type: 'varchar', length: 50, unique: true })
  code!: string;

  @ApiProperty({ example: 'Monthly VIP' })
  @Column({ type: 'varchar', length: 100 })
  name!: string;

  /** Minor currency units (pesewas/kobo/cents) to avoid float rounding. */
  @ApiProperty({ example: 50000, description: 'Price in minor currency units' })
  @Column({ type: 'int' })
  priceMinor!: number;

  @ApiProperty({ example: 'GHS' })
  @Column({ type: 'varchar', length: 3 })
  currency!: string;

  @ApiProperty({ enum: PlanInterval })
  @Column({ type: 'enum', enum: PlanInterval })
  interval!: PlanInterval;

  /** How many `interval` units one purchase grants, e.g. 3 for "3 months". */
  @ApiProperty({ example: 1 })
  @Column({ type: 'int', default: 1 })
  intervalCount!: number;

  @ApiProperty({ type: [String] })
  @Column({ type: 'jsonb', default: () => "'[]'" })
  features!: string[];

  @ApiProperty()
  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  @ApiProperty({ required: false })
  @Column({ type: 'boolean', default: false })
  isPopular!: boolean;

  @ApiProperty({ description: 'Grace period after expiry before downgrade' })
  @Column({ type: 'int', default: 3 })
  graceDays!: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  /** Total days one purchase of this plan covers. */
  durationDays(): number {
    const unit =
      this.interval === PlanInterval.DAY
        ? 1
        : this.interval === PlanInterval.MONTH
          ? 30
          : 365;
    return unit * this.intervalCount;
  }
}
