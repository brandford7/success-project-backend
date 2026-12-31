import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
  Check,
} from 'typeorm';
import { ApiHideProperty } from '@nestjs/swagger';
import { User } from '../../users/entities/user.entity';
import { TipsterProfile } from '../../tipsters/entities/tipster-profile.entity';

export enum TipStatus {
  PENDING = 'pending',
  WON = 'won',
  LOST = 'lost',
  VOID = 'void',
}

@Entity('tips')
@Index(['status'])
@Index(['kickoffTime'])
@Index(['isVip'])
// Hot feed path: filter by access tier + status, ordered by kickoff.
@Index('idx_tips_vip_status_kickoff', ['isVip', 'status', 'kickoffTime'])
@Index('idx_tips_created_by', ['createdBy'])
// Tipster tips are always free (stage 1 of the tipster marketplace).
@Check('CHK_tips_tipster_free', '"tipsterId" IS NULL OR "isVip" = false')
export class Tip {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // Trigram GIN index (migration TipsMatchSearch) for the team/match search.
  @Index('idx_tips_match_trgm', { synchronize: false })
  @Column({ type: 'varchar', length: 200 })
  match!: string;

  // Trigram GIN index (migration PerformanceIndexes) for the ILIKE league filter.
  @Index('idx_tips_league_trgm', { synchronize: false })
  @Column({ type: 'varchar', length: 100 })
  league!: string;

  @Column({ type: 'varchar', length: 200 })
  pick!: string;

  //newly added for testing
  @Column({ type: 'varchar', length: 50, default: 'General' })
  category!: string;

  @Column({ type: 'decimal', precision: 5, scale: 2 })
  odds!: number;

  @Column({ type: 'text', nullable: true })
  reasoning!: string | null;

  @Column({ type: 'timestamptz' })
  kickoffTime!: Date;

  @Column({
    type: 'enum',
    enum: TipStatus,
    default: TipStatus.PENDING,
  })
  status!: TipStatus;

  @Column({ type: 'text', nullable: true })
  resultNotes!: string | null;

  /**
   * Final scoreline, set by the admin alongside `status` when resulting a
   * tip. Nullable because older/void tips may never have one. Feeds the
   * gamification module's exact-scoreline prediction bonus — see
   * `src/gamification/entities/prediction.entity.ts`.
   */
  @Column({ type: 'smallint', nullable: true })
  homeScore!: number | null;

  @Column({ type: 'smallint', nullable: true })
  awayScore!: number | null;

  @Column({ type: 'boolean', default: false })
  isVip!: boolean;

  /**
   * Scheduled publishing: while in the future the tip is invisible to every
   * non-admin read (lists, facets, record, statistics, detail, predictions).
   * NULL = published immediately.
   */
  @Index('idx_tips_publish_at', { synchronize: false })
  @Column({ type: 'timestamptz', nullable: true })
  publishAt!: Date | null;

  // Not eager: eager loading joined the full user row (email, phone) onto every
  // tip read, including the public feed. Joined explicitly, id-only, where needed.
  /**
   * Plain id of the creator (same DB column as the relation below). Lets list
   * queries read the creator id WITHOUT a join, which also lets LIMIT/OFFSET run
   * directly instead of TypeORM's two-step "distinct ids" pagination.
   */
  @ApiHideProperty()
  @Column({
    type: 'uuid',
    name: 'created_by',
    nullable: true,
    insert: false,
    update: false,
  })
  createdById!: string | null;

  @ManyToOne(() => User, { eager: false })
  @JoinColumn({ name: 'created_by' })
  createdBy!: User;

  /**
   * NULL = a house tip (posted by an admin). Set = a tipster's own tip, shown
   * only on /tipsters pages and never in house lists, record or statistics.
   * Indexes (migration TipsterProfiles): partial (tipsterId, kickoffTime) and
   * the one-tip-per-fixture guard on (tipsterId, fixtureKey, kickoff UTC day)
   * (migration TipsterFairPlay).
   */
  @ApiHideProperty()
  @Index('IDX_tips_tipster_kickoff', { synchronize: false })
  @Index('UQ_tips_tipster_fixture', { synchronize: false })
  @Column({ type: 'uuid', nullable: true })
  tipsterId!: string | null;

  /** Tipster tips: normalised "team a | team b" (tipster-text fixtureKey). */
  @ApiHideProperty()
  @Index('IDX_tips_fixture_key', { synchronize: false })
  @Column({ type: 'varchar', length: 200, nullable: true })
  fixtureKey!: string | null;

  /** Tipster tips: withdrawn by the tipster (soft delete, hidden everywhere). */
  @ApiHideProperty()
  @Column({ type: 'timestamptz', nullable: true })
  withdrawnAt!: Date | null;

  /** Tipster tips: an admin set the odds to the real price (shown on the tip). */
  @ApiHideProperty()
  @Column({ type: 'timestamptz', nullable: true })
  oddsCorrectedAt!: Date | null;

  /** Tipster tips: an admin hid the reasoning (logged; the public sees "Reasoning hidden by admin"). */
  @ApiHideProperty()
  @Column({ type: 'timestamptz', nullable: true })
  reasoningHiddenAt!: Date | null;

  @ApiHideProperty()
  @ManyToOne(() => TipsterProfile, { onDelete: 'CASCADE', eager: false })
  @JoinColumn({
    name: 'tipsterId',
    foreignKeyConstraintName: 'FK_tips_tipster',
  })
  tipster?: TipsterProfile | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  // Helper methods
  isPending(): boolean {
    return this.status === TipStatus.PENDING;
  }

  isSettled(): boolean {
    return [TipStatus.WON, TipStatus.LOST, TipStatus.VOID].includes(
      this.status,
    );
  }

  getStatusColor(): string {
    switch (this.status) {
      case TipStatus.WON:
        return 'green';
      case TipStatus.LOST:
        return 'red';
      case TipStatus.VOID:
        return 'gray';
      default:
        return 'yellow';
    }
  }
}
