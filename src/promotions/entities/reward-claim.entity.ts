import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Partner } from './partner.entity';

export type RewardClaimStatus = 'pending' | 'approved' | 'rejected';
export const REWARD_CLAIM_STATUSES: RewardClaimStatus[] = [
  'pending',
  'approved',
  'rejected',
];

/**
 * "Sign up through our link, get 7 VIP days": the member sends the bookmaker
 * account ID they opened, the admin checks it in the affiliate dashboard and
 * approves (7 VIP days through the audited admin grant) or rejects with a
 * reason. Nothing is granted automatically.
 *
 * Limits (partial unique indexes, created in the migration):
 *  - one approved claim per user and partner;
 *  - one open (pending) claim per user at a time;
 *  - an account ID counts once per partner (rejected claims do not block it,
 *    so a typo or someone else's false claim can be corrected).
 * "One reward per user" across partners is checked in RewardClaimsService.
 */
@Entity('reward_claims')
@Check(
  'CHK_reward_claims_status',
  `"status" IN ('pending', 'approved', 'rejected')`,
)
@Index('IDX_reward_claims_status_created', ['status', 'createdAt'])
@Index('IDX_reward_claims_user', ['userId'])
@Index('UQ_reward_claims_user_partner_approved', ['userId', 'partnerId'], {
  unique: true,
  where: `"status" = 'approved'`,
})
@Index('UQ_reward_claims_user_pending', ['userId'], {
  unique: true,
  where: `"status" = 'pending'`,
})
@Index('UQ_reward_claims_partner_account', ['partnerId', 'accountId'], {
  unique: true,
  where: `"status" <> 'rejected'`,
})
export class RewardClaim {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_reward_claims_id',
  })
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_reward_claims_user',
  })
  user?: User;

  @Column({ type: 'uuid' })
  partnerId!: string;

  @ManyToOne(() => Partner, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'partnerId',
    foreignKeyConstraintName: 'FK_reward_claims_partner',
  })
  partner?: Partner;

  /** Bookmaker account ID, normalised (spaces removed, upper case). */
  @Column({ type: 'varchar', length: 40 })
  accountId!: string;

  /** The member's optional note. */
  @Column({ type: 'varchar', length: 300, nullable: true })
  note!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'pending' })
  status!: RewardClaimStatus;

  @Column({ type: 'uuid', nullable: true })
  reviewedBy!: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'reviewedBy',
    foreignKeyConstraintName: 'FK_reward_claims_reviewer',
  })
  reviewer?: User | null;

  @Column({ type: 'timestamptz', nullable: true })
  reviewedAt!: Date | null;

  /** The admin's reason when rejected (shown to the member and emailed). */
  @Column({ type: 'varchar', length: 300, nullable: true })
  reviewNote!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
