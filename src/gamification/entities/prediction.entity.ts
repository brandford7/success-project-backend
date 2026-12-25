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
import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../users/entities/user.entity';
import { Tip } from '../../tips/entities/tip.entity';

export enum PredictedOutcome {
  WIN = 'win',
  LOSE = 'lose',
  VOID = 'void',
}

export enum PredictionStatus {
  PENDING = 'pending',
  CORRECT = 'correct',
  INCORRECT = 'incorrect',
  VOID = 'void',
}

/**
 * A user's own call on how an admin-published tip will resolve, scored once
 * the tip settles.
 *
 * `Unique(['userId', 'tipId'])` is both an anti-abuse control (one guess per
 * tip, not a dozen attempts to find the right answer) and half of the
 * settlement idempotency story — see `settledAt` below.
 */
@Entity('predictions')
@Unique('uq_predictions_user_tip', ['userId', 'tipId'])
@Index('idx_predictions_tip_unsettled', ['tipId'], {
  where: '"settledAt" IS NULL',
})
@Index('idx_predictions_user_created', ['userId', 'createdAt'])
export class Prediction {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Column({ type: 'uuid' })
  tipId!: string;

  @ManyToOne(() => Tip, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tipId' })
  tip!: Tip;

  @ApiProperty({ enum: PredictedOutcome })
  @Column({ type: 'enum', enum: PredictedOutcome })
  predictedOutcome!: PredictedOutcome;

  /** Optional scoreline guess, for the exact-score bonus. Both or neither. */
  @Column({ type: 'smallint', nullable: true })
  predictedHomeScore!: number | null;

  @Column({ type: 'smallint', nullable: true })
  predictedAwayScore!: number | null;

  @ApiProperty({ enum: PredictionStatus })
  @Column({
    type: 'enum',
    enum: PredictionStatus,
    default: PredictionStatus.PENDING,
  })
  status!: PredictionStatus;

  @ApiProperty({ nullable: true })
  @Column({ type: 'int', nullable: true })
  pointsAwarded!: number | null;

  /**
   * Set exactly once, by the settlement transaction. A prediction with a
   * non-null `settledAt` is never revisited — this, plus the ledger's unique
   * index (see PointsLedgerEntry), is what makes re-running settlement for a
   * tip safe.
   */
  @Column({ type: 'timestamptz', nullable: true })
  settledAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
