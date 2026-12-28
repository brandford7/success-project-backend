import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Partner } from './partner.entity';

/** Views and clicks per partner, placement and UTC day (upserted counters). */
@Entity('promo_daily_stats')
@Index('IDX_promo_daily_stats_day', ['day'])
export class PromoDailyStat {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_promo_daily_stats',
  })
  partnerId!: string;

  @PrimaryColumn({
    type: 'varchar',
    length: 20,
    primaryKeyConstraintName: 'PK_promo_daily_stats',
  })
  placement!: string;

  @PrimaryColumn({
    type: 'date',
    primaryKeyConstraintName: 'PK_promo_daily_stats',
  })
  day!: string;

  @ManyToOne(() => Partner, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'partnerId',
    foreignKeyConstraintName: 'FK_promo_daily_stats_partner',
  })
  partner?: Partner;

  @Column({ type: 'int', default: 0 })
  views!: number;

  @Column({ type: 'int', default: 0 })
  clicks!: number;

  /** Clicks that were the visitor's first on this partner that day. */
  @Column({ type: 'int', default: 0 })
  uniqueClicks!: number;
}
