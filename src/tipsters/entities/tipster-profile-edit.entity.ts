import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { TipsterProfile } from './tipster-profile.entity';

/**
 * Append-only log of profile changes after approval, shown to admins:
 * bio and league edits (live at once) and display-name requests and decisions.
 */
@Entity('tipster_profile_edits')
@Index('IDX_tipster_profile_edits_profile', ['profileId', 'editedAt'])
export class TipsterProfileEdit {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_tipster_profile_edits_id',
  })
  id!: string;

  @Column({ type: 'uuid' })
  profileId!: string;

  @ManyToOne(() => TipsterProfile, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'profileId',
    foreignKeyConstraintName: 'FK_tipster_profile_edits_profile',
  })
  profile?: TipsterProfile;

  /** bio | leagues | displayName */
  @Column({ type: 'varchar', length: 20 })
  field!: string;

  /** live (applied at once) | requested | approved | rejected */
  @Column({ type: 'varchar', length: 12 })
  action!: string;

  @Column({ type: 'text', nullable: true })
  oldValue!: string | null;

  @Column({ type: 'text', nullable: true })
  newValue!: string | null;

  /** The admin who made the change (admin drawer only, never public); null for the tipster's own changes. */
  @Column({ type: 'uuid', nullable: true })
  adminId!: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'adminId',
    foreignKeyConstraintName: 'FK_tipster_profile_edits_admin',
  })
  admin?: User;

  @CreateDateColumn({ type: 'timestamptz' })
  editedAt!: Date;
}
