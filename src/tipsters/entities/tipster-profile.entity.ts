import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

export enum TipsterStatus {
  PENDING = 'pending',
  ACTIVE = 'active',
  REJECTED = 'rejected',
  SUSPENDED = 'suspended',
}

/**
 * A member who applied to post their own tips. Only `active` tipsters may post,
 * and only their tips are public. Stage 1 is free tips only: nothing here
 * handles money (`paidApprovedAt` is reserved for stage 2 and never set).
 */
@Entity('tipster_profiles')
@Check('CHK_tipster_profiles_handle', `"handle" ~ '^[a-z0-9_-]{3,24}$'`)
@Unique('UQ_tipster_profiles_user', ['userId'])
@Unique('UQ_tipster_profiles_handle', ['handle'])
@Index('IDX_tipster_profiles_status', ['status'])
export class TipsterProfile {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_tipster_profiles_id',
  })
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_tipster_profiles_user',
  })
  user?: User;

  /** Public URL name: lowercase a-z 0-9 _ -, 3-24 characters. Fixed once approved. */
  @Column({ type: 'varchar', length: 24 })
  handle!: string;

  @Column({ type: 'varchar', length: 40 })
  displayName!: string;

  @Column({ type: 'varchar', length: 400, default: '' })
  bio!: string;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  leagues!: string[];

  @Column({
    type: 'enum',
    // the default name is tipster_profiles_status_enum (as in the migration);
    // naming it explicitly makes TypeORM report a schema difference
    enum: TipsterStatus,
    default: TipsterStatus.PENDING,
  })
  status!: TipsterStatus;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  appliedAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  reviewedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  reviewedById!: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'reviewedById',
    foreignKeyConstraintName: 'FK_tipster_profiles_reviewer',
  })
  reviewedBy?: User | null;

  /** First approval to post (kept through suspensions): "member since". */
  @Column({ type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @Column({ type: 'varchar', length: 400, nullable: true })
  rejectionReason!: string | null;

  @Column({ type: 'varchar', length: 400, nullable: true })
  suspendedReason!: string | null;

  /** A new display name waiting for admin review (the public keeps `displayName` until approved). */
  @Column({ type: 'varchar', length: 40, nullable: true })
  pendingDisplayName!: string | null;

  /** A new bio waiting for admin review (the public keeps `bio` until approved). */
  @Column({ type: 'varchar', length: 400, nullable: true })
  pendingBio!: string | null;

  /** New leagues waiting for admin review (the public keeps `leagues` until approved). */
  @Column({ type: 'text', array: true, nullable: true })
  pendingLeagues!: string[] | null;

  /** Tips voided by an admin as posted after kick-off or for a wrong fixture. */
  @Column({ type: 'int', default: 0 })
  strikes!: number;

  @Column({ type: 'varchar', length: 400, nullable: true })
  lastStrikeReason!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  lastStrikeAt!: Date | null;

  /** Stage 2 (paid tips): when an admin allowed charging. Never set in stage 1. */
  @Column({ type: 'timestamptz', nullable: true })
  paidApprovedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
