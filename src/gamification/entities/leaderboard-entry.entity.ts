import {
  Entity,
  Index,
  PrimaryColumn,
  Column,
  JoinColumn,
  ManyToOne,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { ApiProperty } from '@nestjs/swagger';

export enum LeaderboardPeriod {
  ALL_TIME = 'all_time',
  MONTHLY = 'monthly',
  WEEKLY = 'weekly',
}

/**
 * Materialised rank table, rebuilt by a periodic job
 * (`leaderboard.service.ts`'s `@Cron`) rather than computed per request.
 *
 * `periodKey` scopes monthly/weekly rows to a specific period — e.g.
 * `"2026-11"` or `"2026-W46"` — so historical leaderboards remain queryable
 * after the period ends; `"all"` for the all-time board. Reading a page of
 * the leaderboard is then one index-ordered range scan
 * (`WHERE period = ? AND periodKey = ? ORDER BY rank LIMIT ?`), and finding
 * "my rank" is a single-row point lookup on the primary key.
 */
@Entity('leaderboard_entries')
@Index('idx_leaderboard_period_rank', ['period', 'periodKey', 'rank'])
export class LeaderboardEntry {
  @PrimaryColumn({ type: 'enum', enum: LeaderboardPeriod, name: 'period' })
  period!: LeaderboardPeriod;

  @PrimaryColumn({ type: 'varchar', length: 20, name: 'periodKey' })
  periodKey!: string;

  @PrimaryColumn({ type: 'uuid', name: 'userId' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @ApiProperty()
  @Column({ type: 'int' })
  rank!: number;

  /**
   * Standard competition rank (ties share a rank, the next rank skips:
   * 1, 2, =3, =3, 5). `rank` above is the unique display/pagination position.
   * Nullable only until the first rebuild after the migration.
   */
  @ApiProperty({ nullable: true })
  @Column({ type: 'int', nullable: true })
  competitionRank!: number | null;

  @ApiProperty()
  @Column({ type: 'int' })
  points!: number;

  @Column({ type: 'timestamptz' })
  computedAt!: Date;
}
