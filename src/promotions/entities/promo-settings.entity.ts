import {
  Check,
  Column,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Single-row settings for the promotions module (id is always 1). */
@Entity('promo_settings')
@Check('CHK_promo_settings_singleton', '"id" = 1')
export class PromoSettings {
  @PrimaryColumn({
    type: 'smallint',
    default: 1,
    primaryKeyConstraintName: 'PK_promo_settings_id',
  })
  id!: number;

  /** Sponsored row inside fixture lists. Off by default. */
  @Column({ type: 'boolean', default: false })
  listRowEnabled!: boolean;

  @Column({
    type: 'text',
    array: true,
    default: () => "'{home,dashboard,list_row}'",
  })
  vipHidePlacements!: string[];

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
