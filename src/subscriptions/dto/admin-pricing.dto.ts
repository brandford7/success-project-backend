import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
} from 'class-validator';
import { CHECKOUT_GATEWAYS, CURRENCIES } from '../pricing';

export class SetPlanPriceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  planId!: string;

  @ApiProperty({ enum: CURRENCIES })
  @IsIn(CURRENCIES)
  currency!: string;

  @ApiProperty({
    required: false,
    example: '12000',
    description: 'Major units, more than 0, at most 2 decimals',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\s*\d[\d,]{0,12}(\.\d{1,2})?\s*$/, {
    message: 'amount must be a number with at most 2 decimals',
  })
  amount?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class SetCurrencyGatewayDto {
  @ApiProperty({ enum: CURRENCIES })
  @IsIn(CURRENCIES)
  currency!: string;

  @ApiProperty({ enum: CHECKOUT_GATEWAYS })
  @IsIn(CHECKOUT_GATEWAYS)
  gateway!: string;

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;
}
