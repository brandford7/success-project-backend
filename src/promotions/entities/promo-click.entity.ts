import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Partner } from './partner.entity';

/**
 * One affiliate click. No raw IP: `visitorHash` is sha256(IP + a salt that
 * rotates daily and is derived from a server secret), so clicks can be
 * de-duplicated within a day but not linked across days or back to an IP.
 */
@Entity('promo_clicks')
@Index('IDX_promo_clicks_partner_created', ['partnerId', 'createdAt'])
// One "first click" per (partner, visitor hash). The hash rotates daily, so
// this is one unique click per visitor, partner and UTC day; the insert's
// ON CONFLICT on this partial index makes the claim atomic.
@Index('UQ_promo_clicks_first', ['partnerId', 'visitorHash'], {
  unique: true,
  where: '"firstOfDay"',
})
export class PromoClick {
  @PrimaryGeneratedColumn('increment', {
    type: 'bigint',
    primaryKeyConstraintName: 'PK_promo_clicks_id',
  })
  id!: string;

  @Column({ type: 'uuid' })
  partnerId!: string;

  @ManyToOne(() => Partner, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'partnerId',
    foreignKeyConstraintName: 'FK_promo_clicks_partner',
  })
  partner?: Partner;

  @Column({ type: 'varchar', length: 20 })
  placement!: string;

  @Column({ type: 'uuid', nullable: true })
  tipId!: string | null;

  @Column({ type: 'varchar', length: 2, nullable: true })
  country!: string | null;

  @Column({ type: 'varchar', length: 64 })
  visitorHash!: string;

  /** True on the visitor's first click on this partner today. */
  @Column({ type: 'boolean', default: false })
  firstOfDay!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
