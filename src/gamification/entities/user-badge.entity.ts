import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { ApiProperty } from '@nestjs/swagger';
import { Badge } from './badge.entity';

/** One row per (user, badge) they've unlocked. Append-only. */
@Entity('user_badges')
@Unique('uq_user_badges_user_badge', ['userId', 'badgeId'])
@Index('idx_user_badges_user', ['userId'])
export class UserBadge {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'uuid' })
  badgeId!: string;

  @ManyToOne(() => Badge, { eager: true })
  @JoinColumn({ name: 'badgeId' })
  badge!: Badge;

  @ApiProperty({ type: String, format: 'date-time' })
  @CreateDateColumn({ type: 'timestamptz' })
  unlockedAt!: Date;
}
