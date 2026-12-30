import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Tip } from '../../tips/entities/tip.entity';
import { TipsterProfile } from './tipster-profile.entity';

/**
 * Append-only log of every change a tipster makes to a posted tip (only pick,
 * odds and reasoning can change). Rows are never updated; they go only when
 * the tip itself is deleted (allowed until 5 minutes before kickoff).
 */
@Entity('tipster_tip_edits')
@Index('IDX_tipster_tip_edits_tip', ['tipId', 'editedAt'])
export class TipsterTipEdit {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_tipster_tip_edits_id',
  })
  id!: string;

  @Column({ type: 'uuid' })
  tipId!: string;

  @ManyToOne(() => Tip, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'tipId',
    foreignKeyConstraintName: 'FK_tipster_tip_edits_tip',
  })
  tip?: Tip;

  @Column({ type: 'uuid' })
  tipsterId!: string;

  @ManyToOne(() => TipsterProfile, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'tipsterId',
    foreignKeyConstraintName: 'FK_tipster_tip_edits_tipster',
  })
  tipster?: TipsterProfile;

  /** Changed fields: { field: { from, to } }. */
  @Column({ type: 'jsonb' })
  changes!: Record<string, { from: unknown; to: unknown }>;

  @CreateDateColumn({ type: 'timestamptz' })
  editedAt!: Date;
}
