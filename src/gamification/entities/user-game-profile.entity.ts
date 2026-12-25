import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../users/entities/user.entity';

/**
 * Denormalised running totals — one row per user, updated transactionally
 * alongside every ledger write.
 *
 * This is what every "my stats" / leaderboard read actually queries: a
 * single-row lookup by primary key, never a `SUM()` over the whole ledger.
 * The ledger remains the source of truth and can always be used to rebuild
 * this table if it's ever suspected to have drifted.
 */
@Entity('user_game_profiles')
export class UserGameProfile {
  @ApiProperty({ format: 'uuid' })
  @PrimaryColumn('uuid')
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @ApiProperty()
  @Column({ type: 'int', default: 0 })
  totalPoints!: number;

  @ApiProperty()
  @Column({ type: 'int', default: 1 })
  level!: number;

  @ApiProperty()
  @Column({ type: 'int', default: 0 })
  predictionsSettled!: number;

  @ApiProperty()
  @Column({ type: 'int', default: 0 })
  predictionsCorrect!: number;

  @ApiProperty()
  @Column({ type: 'int', default: 0 })
  currentWinStreak!: number;

  @ApiProperty()
  @Column({ type: 'int', default: 0 })
  longestWinStreak!: number;

  @ApiProperty()
  @Column({ type: 'int', default: 0 })
  currentLoginStreak!: number;

  @ApiProperty()
  @Column({ type: 'int', default: 0 })
  longestLoginStreak!: number;

  /** Date-only (no time component matters); used to compute streak deltas. */
  @ApiProperty({ nullable: true })
  @Column({ type: 'date', nullable: true })
  lastLoginDate!: string | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  /** 500 points per level, transparent and easy to communicate to users. */
  static levelForPoints(totalPoints: number): number {
    return Math.max(1, Math.floor(totalPoints / 500) + 1);
  }

  static pointsForNextLevel(level: number): number {
    return level * 500;
  }
}
