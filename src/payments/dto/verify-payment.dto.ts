import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { PaymentGateway } from '../enums/payment-gateway.enum';

const CLIENT_SELECTABLE_GATEWAYS = [
  PaymentGateway.PAYSTACK,
  PaymentGateway.KORA,
  PaymentGateway.CRYPTO,
] as const;

export class VerifyPaymentDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  reference!: string;

  @ApiProperty({ enum: CLIENT_SELECTABLE_GATEWAYS })
  @IsIn(CLIENT_SELECTABLE_GATEWAYS)
  gateway!: PaymentGateway;
}
