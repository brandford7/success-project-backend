import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Which payment gateway may charge which currency (migration
 * PlanPrices1796800000000). GHS starts on for Paystack, Kora and crypto;
 * every other pair starts off until the owner confirms the gateway account
 * can collect that currency and switches it on in admin.
 */
@Entity('currency_gateways')
export class CurrencyGateway {
  @PrimaryColumn({ type: 'varchar', length: 3 })
  currency!: string;

  /** paystack | kora | crypto */
  @PrimaryColumn({ type: 'varchar', length: 16 })
  gateway!: string;

  @Column({ type: 'boolean', default: false })
  enabled!: boolean;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
