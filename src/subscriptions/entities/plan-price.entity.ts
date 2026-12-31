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
import { Plan } from './plan.entity';

/**
 * One plan's price in one currency (migration PlanPrices1796800000000).
 * The GHS row is mirrored onto plans.priceMinor for older readers. Prices
 * are never taken from the client: checkout looks them up here.
 */
@Entity('plan_prices')
@Index('uq_plan_prices_plan_currency', ['planId', 'currency'], { unique: true })
export class PlanPrice {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  planId!: string;

  @ManyToOne(() => Plan, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'planId' })
  plan!: Plan;

  /** GHS, NGN, KES, USD, ZAR, XOF or XAF (CHECK constraint). */
  @Column({ type: 'varchar', length: 3 })
  currency!: string;

  /** Minor units (pesewas, kobo, cents). Always > 0 (CHECK constraint). */
  @Column({ type: 'int' })
  priceMinor!: number;

  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
