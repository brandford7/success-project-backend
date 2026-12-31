import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { TipsterProfile } from './tipster-profile.entity';

/**
 * Tips posted per tipster per UTC day. Counts every post, including tips
 * deleted afterwards, so deleting does not free a slot under the daily cap.
 */
@Entity('tipster_daily_posts')
export class TipsterDailyPost {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_tipster_daily_posts',
  })
  tipsterId!: string;

  @PrimaryColumn({
    type: 'date',
    primaryKeyConstraintName: 'PK_tipster_daily_posts',
  })
  day!: string;

  @ManyToOne(() => TipsterProfile, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'tipsterId',
    foreignKeyConstraintName: 'FK_tipster_daily_posts_tipster',
  })
  tipster?: TipsterProfile;

  @Column({ type: 'int', default: 0 })
  count!: number;
}
