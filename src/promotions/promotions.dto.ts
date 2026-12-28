import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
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
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateNested,
  ValidationOptions,
  buildMessage,
} from 'class-validator';
import { PLACEMENTS, VIEW_BATCH_MAX } from './promotions.constants';
import type { Placement } from './promotions.constants';
import { isValidAffiliateUrl, SLUG_RE } from './promo-validation';

/** Absolute https URL, no credentials / whitespace / javascript: / data:. */
export function IsAffiliateUrl(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isAffiliateUrl',
      validator: {
        validate: (value: unknown) => isValidAffiliateUrl(value),
        defaultMessage: buildMessage(
          (each) => `${each}$property must be an absolute https:// URL`,
          options,
        ),
      },
    },
    options,
  );
}

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** '' -> null so an emptied form field clears the value. */
const trimToNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  return t === '' ? null : t;
};
const upperList = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? (value as unknown[]).map((v) =>
        typeof v === 'string' ? v.trim().toUpperCase() : v,
      )
    : value;
const trimList = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? (value as unknown[]).map((v) => (typeof v === 'string' ? v.trim() : v))
    : value;

// --- public ------------------------------------------------------------------

export class PromotionsQueryDto {
  @ApiProperty({ enum: PLACEMENTS })
  @IsIn(PLACEMENTS)
  placement!: Placement;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  tipId?: string;
}

export class ViewItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  partnerId!: string;

  @ApiProperty({ enum: PLACEMENTS })
  @IsIn(PLACEMENTS)
  placement!: Placement;
}

export class RecordViewsDto {
  @ApiProperty({ type: [ViewItemDto], minItems: 1, maxItems: VIEW_BATCH_MAX })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(VIEW_BATCH_MAX)
  @ValidateNested({ each: true })
  @Type(() => ViewItemDto)
  items!: ViewItemDto[];
}

// --- admin -------------------------------------------------------------------

export class CreatePartnerDto {
  @ApiProperty({ maxLength: 60 })
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  name!: string;

  @ApiPropertyOptional({ description: 'Derived from the name when omitted' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(SLUG_RE, {
    message: 'slug must be 1-40 lowercase letters, digits or dashes',
  })
  slug?: string;

  @ApiProperty({ example: 'https://refpa.example.com/L?tag=abc' })
  @Transform(trim)
  @IsString()
  @MaxLength(2048)
  @IsAffiliateUrl()
  affiliateUrl!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 30 })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(30)
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message: 'promoCode may contain letters, digits, - and _ only',
  })
  promoCode?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 80 })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(80)
  bonusHeadline?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 200 })
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @MaxLength(200)
  bonusTerms?: string | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @Transform(trimList)
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @Length(1, 30, { each: true })
  paymentMethods?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'ISO 3166-1 alpha-2; empty = all',
  })
  @IsOptional()
  @Transform(upperList)
  @IsArray()
  @ArrayMaxSize(250)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(/^[A-Z]{2}$/, {
    each: true,
    message: 'countries must be ISO 3166-1 alpha-2 codes',
  })
  countries?: string[];

  @ApiPropertyOptional({ enum: PLACEMENTS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(PLACEMENTS, { each: true })
  placements?: Placement[];

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 10 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  weight?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string | null;
}

export class UpdatePartnerDto extends PartialType(CreatePartnerDto) {}

export class ReorderPartnersDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class UpdatePromoSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  listRowEnabled?: boolean;

  @ApiPropertyOptional({ enum: PLACEMENTS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(PLACEMENTS, { each: true })
  vipHidePlacements?: Placement[];
}

export class PromoStatsQueryDto {
  @ApiPropertyOptional({ example: '2027-01-01' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2027-01-07' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}
