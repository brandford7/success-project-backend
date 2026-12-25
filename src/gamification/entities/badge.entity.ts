import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';

export enum BadgeRuleType {
  TOTAL_POINTS = 'total_points',
  WIN_STREAK = 'win_streak',
  PREDICTIONS_CORRECT = 'predictions_correct',
  LOGIN_STREAK = 'login_streak',
}

export interface BadgeUnlockRule {
  type: BadgeRuleType;
  threshold: number;
}

/**
 * Catalogue of unlockable achievements. `unlockRule` is data, not code, so
 * new badges can be added via the seed (or an admin endpoint, if one is
 * added later) without a deploy.
 */
@Entity('badges')
export class Badge {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ApiProperty({ example: 'hot-streak-5' })
  @Column({ type: 'varchar', length: 50, unique: true })
  code!: string;

  @ApiProperty()
  @Column({ type: 'varchar', length: 100 })
  name!: string;

  @ApiProperty()
  @Column({ type: 'varchar', length: 255 })
  description!: string;

  @ApiProperty({ example: 'flame' })
  @Column({ type: 'varchar', length: 50, default: 'trophy' })
  icon!: string;

  @ApiProperty()
  @Column({ type: 'jsonb' })
  unlockRule!: BadgeUnlockRule;

  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
