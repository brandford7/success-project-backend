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
import { User } from '../../users/entities/user.entity';
import { TipsterProfile } from './tipster-profile.entity';

/**
 * Append-only log of every change to a posted tipster tip: the tipster's
 * reasoning edits and an admin's odds corrections (actor 'admin', with a
 * reason). Rows are never updated or deleted (tips are withdrawn, not deleted).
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

  /** Who made the change: 'tipster' or 'admin'. */
  @Column({ type: 'varchar', length: 10, default: 'tipster' })
  actor!: 'tipster' | 'admin';

  /** Admin corrections: why (shown in the admin log). */
  @Column({ type: 'varchar', length: 400, nullable: true })
  reason!: string | null;

  /** The admin who made the change (admin drawer only, never public); null for the tipster's own changes. */
  @Column({ type: 'uuid', nullable: true })
  adminId!: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'adminId',
    foreignKeyConstraintName: 'FK_tipster_tip_edits_admin',
  })
  admin?: User;

  @CreateDateColumn({ type: 'timestamptz' })
  editedAt!: Date;
}
