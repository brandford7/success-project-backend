import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

/** A bookmaker / advertiser whose offer can be shown in promo placements. */
@Entity('promo_partners')
@Unique('UQ_promo_partners_slug', ['slug'])
export class Partner {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_promo_partners_id',
  })
  id!: string;

  @Column({ type: 'varchar', length: 60 })
  name!: string;

  @Column({ type: 'varchar', length: 40 })
  slug!: string;

  /** Logo bytes (PNG/JPEG/WebP, <= 200 KB). Never selected by default. */
  @Column({ type: 'bytea', nullable: true, select: false })
  logo!: Buffer | null;

  /** First 16 hex chars of sha256(logo); part of the immutable logo URL. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  logoHash!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  logoMime!: string | null;

  @Column({ type: 'int', nullable: true })
  logoWidth!: number | null;

  @Column({ type: 'int', nullable: true })
  logoHeight!: number | null;

  @Column({ type: 'int', nullable: true })
  logoBytes!: number | null;

  /** https only, validated on write; the ONLY redirect target of /go/:slug. */
  @Column({ type: 'varchar', length: 2048 })
  affiliateUrl!: string;

  @Column({ type: 'varchar', length: 30, nullable: true })
  promoCode!: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  bonusHeadline!: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  bonusTerms!: string | null;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  paymentMethods!: string[];

  /** ISO alpha-2, upper case. Empty = every country. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  countries!: string[];

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  placements!: string[];

  @Column({ type: 'int', default: 10 })
  weight!: number;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  startsAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  endsAt!: Date | null;

  @Column({ type: 'int', default: 0 })
  sortOrder!: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
