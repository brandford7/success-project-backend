import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** Idempotency record for admin bulk operations (one row per client key). */
@Entity('admin_bulk_requests')
export class AdminBulkRequest {
  @PrimaryColumn({
    type: 'varchar',
    length: 100,
    primaryKeyConstraintName: 'PK_admin_bulk_requests_key',
  })
  key!: string;

  @Column({ type: 'uuid' })
  actorId!: string;

  @Column({ type: 'varchar', length: 20 })
  kind!: string;

  /** Stored response; NULL while the first request is still running. */
  @Column({ type: 'jsonb', nullable: true })
  result!: unknown;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
