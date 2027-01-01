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
 * A bookmaker booking code: typed into the bookmaker's site, it loads the
 * listed tips into the bet slip. Created by the admin each day; shown until
 * `validUntil` (by default the earliest kickoff of its tips).
 */
@Entity('booking_codes')
@Index('IDX_booking_codes_valid_until', ['validUntil'])
export class BookingCode {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_booking_codes_id',
  })
  id!: string;

  @Column({ type: 'uuid' })
  partnerId!: string;

  @ManyToOne(() => Partner, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'partnerId',
    foreignKeyConstraintName: 'FK_booking_codes_partner',
  })
  partner?: Partner;

  @Column({ type: 'varchar', length: 40 })
  code!: string;

  @Column({ type: 'varchar', length: 80 })
  label!: string;

  @Column({ type: 'uuid', array: true })
  tipIds!: string[];

  /** Product of the tips' posted odds (admin may leave it empty). */
  @Column({
    type: 'decimal',
    precision: 10,
    scale: 2,
    nullable: true,
    transformer: {
      to: (v: number | null | undefined) => v ?? null,
      from: (v: string | null) => (v == null ? null : Number(v)),
    },
  })
  totalOdds!: number | null;

  @Column({ type: 'timestamptz' })
  validUntil!: Date;

  @Column({ type: 'boolean', default: false })
  isVip!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
