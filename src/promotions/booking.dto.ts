import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BOOKING_PLACEMENTS, type BookingPlacement } from './booking-codes';
import {
  BOOKING_MAX_TIPS,
  REWARD_NOTE_MAX,
  REWARD_REASON_MAX,
} from './promotions.constants';
import {
  REWARD_CLAIM_STATUSES,
  type RewardClaimStatus,
} from './entities/reward-claim.entity';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const trimToNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  return t === '' ? null : t;
};
/** Codes and account IDs are typed with spaces on phones: drop them. */
const compact = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/\s+/g, '') : value;

// --- public -------------------------------------------------------------------

export class BookingCodesQueryDto {
  @ApiProperty({ enum: BOOKING_PLACEMENTS })
  @IsIn(BOOKING_PLACEMENTS)
  placement!: BookingPlacement;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Required for placement=tip',
  })
  @IsOptional()
  @IsUUID()
  tipId?: string;
}

export class CreateRewardClaimDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  partnerId!: string;

  @ApiProperty({ example: '123456789', description: 'Bookmaker account ID' })
  @Transform(compact)
  @IsString()
  @Matches(/^[A-Za-z0-9-]{3,40}$/, {
    message: 'Account ID must be 3 to 40 letters, digits or dashes',
  })
  accountId!: string;

  @ApiPropertyOptional({ maxLength: REWARD_NOTE_MAX })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(REWARD_NOTE_MAX)
  note?: string | null;
}

// --- admin --------------------------------------------------------------------

export class CreateBookingCodeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  partnerId!: string;

  @ApiProperty({ example: 'ABC123' })
  @Transform(compact)
  @IsString()
  @Matches(/^[A-Za-z0-9-]{3,40}$/, {
    message: 'Booking code must be 3 to 40 letters, digits or dashes',
  })
  code!: string;

  @ApiProperty({ example: "Today's free tips", maxLength: 80 })
  @Transform(trim)
  @IsString()
  @Length(1, 80)
  label!: string;

  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BOOKING_MAX_TIPS)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  tipIds!: string[];

  @ApiPropertyOptional({
    description: 'Total odds; computed from the tips when omitted',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1.01)
  @Max(99_999_999)
  totalOdds?: number | null;

  @ApiPropertyOptional({
    description: 'Defaults to the earliest kickoff of the tips',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  validUntil?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isVip?: boolean;
}

export class AdminRewardClaimsQueryDto {
  @ApiPropertyOptional({ enum: REWARD_CLAIM_STATUSES })
  @IsOptional()
  @IsIn(REWARD_CLAIM_STATUSES)
  status?: RewardClaimStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;
}

export class RejectRewardClaimDto {
  @ApiProperty({ maxLength: REWARD_REASON_MAX })
  @Transform(trim)
  @IsString()
  @Length(3, REWARD_REASON_MAX)
  reason!: string;
}
