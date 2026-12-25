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

/**
 * One row per browser/device push subscription.
 *
 * The endpoint URL and the p256dh/auth keys are bearer secrets: anyone holding
 * them can push to that device. They are stored **AES-256-GCM encrypted**
 * (`*Enc` columns; see PushCryptoService) and are never returned by any API or
 * written to logs. `endpointHash` (SHA-256 of the endpoint) is the only
 * plaintext derivative; it provides uniqueness and lookup without decrypting.
 */
@Entity('push_subscriptions')
@Index('uq_push_subscriptions_endpoint_hash', ['endpointHash'], {
  unique: true,
})
// "my live devices" / "who can I push to": partial so revoked rows cost nothing.
@Index('idx_push_subscriptions_user_active', ['userId'], {
  where: '"revokedAt" IS NULL',
})
export class PushSubscription {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user!: User;

  /** SHA-256 hex of the endpoint URL (uniqueness + lookup). */
  @Column({ type: 'varchar', length: 64 })
  endpointHash!: string;

  @Column({ type: 'text' })
  endpointEnc!: string;

  @Column({ type: 'text' })
  p256dhEnc!: string;

  @Column({ type: 'text' })
  authEnc!: string;

  /** Push-service hostname only (e.g. fcm.googleapis.com); not secret. */
  @Column({ type: 'varchar', length: 100 })
  endpointHost!: string;

  /** Short human label for the device list, derived from the User-Agent. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  deviceLabel!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastSuccessAt!: Date | null;

  /** Consecutive failed deliveries; reset on success, revoked past a threshold. */
  @Column({ type: 'int', default: 0 })
  failureCount!: number;

  /** Set when the push service says the subscription is gone, or after repeated failures. */
  @Column({ type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;
}
