import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { PaymentGateway } from '../enums/payment-gateway.enum';
import { CURRENCIES } from '../../subscriptions/pricing';

/** Real, client-selectable payment rails. Excludes ADMIN, which exists only
 *  to tag subscriptions created by an admin grant and must never be reachable
 *  from this user-facing DTO. */
const CLIENT_SELECTABLE_GATEWAYS = [
  PaymentGateway.PAYSTACK,
  PaymentGateway.KORA,
  PaymentGateway.CRYPTO,
] as const;

export class InitializePaymentDto {
  @ApiProperty({
    example: 'monthly',
    description: 'Plan code from GET /subscriptions/plans',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  planCode!: string;

  @ApiProperty({ enum: CLIENT_SELECTABLE_GATEWAYS })
  @IsIn(CLIENT_SELECTABLE_GATEWAYS, {
    message: 'gateway must be one of paystack, kora, crypto',
  })
  gateway!: PaymentGateway;

  @ApiProperty({
    required: false,
    enum: CURRENCIES,
    default: 'GHS',
    description:
      'Currency shown to the visitor. The server looks up the price and refuses a currency the admin has not switched on for this gateway.',
  })
  @IsOptional()
  @IsIn(CURRENCIES)
  currency?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;
}
