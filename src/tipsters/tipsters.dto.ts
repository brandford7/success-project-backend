import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { trim, trimLower } from '../common/transformers';
import {
  BIO_MAX,
  DISPLAY_NAME_MAX,
  DISPLAY_NAME_MIN,
  HANDLE_RE,
  LEAGUES_MAX,
  LEAGUE_MAX,
  ODDS_MAX,
  ODDS_MIN,
  REASON_MAX,
  REASONING_MAX,
  TIPSTER_SORTS,
  type TipsterSort,
} from './tipsters.constants';
import { TipsterStatus } from './entities/tipster-profile.entity';

const HANDLE_MSG =
  'Handle must be 3 to 24 characters: lowercase letters, numbers, _ or -';

const trimList = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? (value as unknown[]).map((v) => (typeof v === 'string' ? v.trim() : v))
    : value;

export class ApplyTipsterDto {
  @Transform(trimLower)
  @IsString()
  @Matches(HANDLE_RE, { message: HANDLE_MSG })
  handle!: string;

  @Transform(trim)
  @IsString()
  @MinLength(DISPLAY_NAME_MIN)
  @MaxLength(DISPLAY_NAME_MAX)
  displayName!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(BIO_MAX)
  bio?: string;

  @IsOptional()
  @Transform(trimList)
  @IsArray()
  @ArrayMaxSize(LEAGUES_MAX)
  @IsString({ each: true })
  @MaxLength(LEAGUE_MAX, { each: true })
  leagues?: string[];
}

export class UpdateTipsterDto {
  /** Only while the application is pending or rejected; fixed once approved. */
  @IsOptional()
  @Transform(trimLower)
  @IsString()
  @Matches(HANDLE_RE, { message: HANDLE_MSG })
  handle?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(DISPLAY_NAME_MIN)
  @MaxLength(DISPLAY_NAME_MAX)
  displayName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(BIO_MAX)
  bio?: string;

  @IsOptional()
  @Transform(trimList)
  @IsArray()
  @ArrayMaxSize(LEAGUES_MAX)
  @IsString({ each: true })
  @MaxLength(LEAGUE_MAX, { each: true })
  leagues?: string[];
}

export class TipsterTipDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Match is required' })
  @MaxLength(200)
  match!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'League is required' })
  @MaxLength(100)
  league!: string;

  @IsDateString({}, { message: 'Kickoff must be a valid date and time' })
  kickoffTime!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  category!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  pick!: string;

  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'Odds can have at most 2 decimal places' },
  )
  @Min(ODDS_MIN, { message: 'Odds must be at least 1.10' })
  @Max(ODDS_MAX, { message: 'Odds must not exceed 20.00' })
  odds!: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REASONING_MAX)
  reasoning?: string;
}

/** An edit sends the whole tip again (same rules as posting). */
export class UpdateTipsterTipDto extends TipsterTipDto {}

export class ListTipstersQueryDto {
  @ApiPropertyOptional({ enum: TIPSTER_SORTS, default: 'profit' })
  @IsOptional()
  @IsIn(TIPSTER_SORTS)
  sort?: TipsterSort;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class PageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class AdminTipstersQueryDto extends PageQueryDto {
  @IsOptional()
  @IsIn(Object.values(TipsterStatus))
  status?: TipsterStatus;
}

export class ReasonDto {
  @Transform(trim)
  @IsString()
  @MinLength(3, { message: 'Give a short reason (3 characters or more)' })
  @MaxLength(REASON_MAX)
  reason!: string;
}
