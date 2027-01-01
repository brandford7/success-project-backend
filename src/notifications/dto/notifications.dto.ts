import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { isValidTimeZone } from '../quiet-hours';

// --- requests ---------------------------------------------------------------

export class PushKeysDto {
  /** Uncompressed P-256 public key: 65 bytes = 87 base64url chars. */
  @ApiProperty({ description: 'base64url, 87 chars' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{86,88}$/, {
    message: 'keys.p256dh is not a valid key',
  })
  p256dh!: string;

  /** 16-byte auth secret = 22 base64url chars. */
  @ApiProperty({ description: 'base64url, 22 chars' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{22,24}$/, {
    message: 'keys.auth is not a valid secret',
  })
  auth!: string;
}

export class SubscribeDto {
  @ApiProperty({
    description: 'PushSubscription.endpoint (https, push-service host only)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  endpoint!: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @IsOptional()
  @IsNumber()
  expirationTime?: number | null;

  @ApiProperty({ type: () => PushKeysDto })
  @ValidateNested()
  @Type(() => PushKeysDto)
  keys!: PushKeysDto;
}

export class UnsubscribeDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  endpoint!: string;
}

@ValidatorConstraint({ name: 'ianaTimeZone', async: false })
class IanaTimeZoneConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isValidTimeZone(value);
  }
  defaultMessage(): string {
    return 'timezone must be a valid IANA time zone, e.g. "Africa/Accra"';
  }
}

export class UpdatePreferencesDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() kickoffReminders?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() predictionSettled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() streakAtRisk?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() vipExpiry?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() newVipTips?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() newFreeTips?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() quietHoursEnabled?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 23 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  quietHoursStart?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 23 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  quietHoursEnd?: number;

  @ApiPropertyOptional({ example: 'Africa/Accra' })
  @IsOptional()
  @IsString()
  @Validate(IanaTimeZoneConstraint)
  timezone?: string;
}

export class BroadcastVipTipsDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    description: 'Number of new tips (shown in the copy)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  count?: number;

  @ApiPropertyOptional({
    description: 'Idempotency token; default is the current hour',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  dedupeToken?: string;
}

// --- responses --------------------------------------------------------------

export class NotificationConfigDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'VAPID public key (base64url) for applicationServerKey',
  })
  publicKey!: string | null;
}

export class PushSubscriptionViewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String, example: 'Chrome on Android' })
  deviceLabel!: string | null;
  @ApiProperty({ example: 'fcm.googleapis.com' }) host!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  lastSuccessAt!: Date | null;
}

export class PreferencesDto {
  @ApiProperty() kickoffReminders!: boolean;
  @ApiProperty() predictionSettled!: boolean;
  @ApiProperty() streakAtRisk!: boolean;
  @ApiProperty() vipExpiry!: boolean;
  @ApiProperty() newVipTips!: boolean;
  @ApiProperty() newFreeTips!: boolean;
  @ApiProperty() quietHoursEnabled!: boolean;
  @ApiProperty({ example: 22 }) quietHoursStart!: number;
  @ApiProperty({ example: 8 }) quietHoursEnd!: number;
  @ApiProperty({ example: 'UTC' }) timezone!: string;
}

export class TestPushResultDto {
  @ApiProperty({ description: 'Live devices the test was addressed to' })
  devices!: number;
  @ApiProperty({ description: 'Devices the push service accepted it for' })
  delivered!: number;
}

export class BroadcastAcceptedDto {
  @ApiProperty() batchId!: string;
  @ApiProperty({
    description: 'VIP holders with a live device and newVipTips enabled',
  })
  audience!: number;
}
