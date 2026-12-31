import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CreateTipDto } from '../tips/dto/create-tip.dto';
import { toBoolean } from '../common/transformers';

export const BULK_MAX = 50;

// --- parse -------------------------------------------------------------------

export class ParseTipsDto {
  @ApiProperty({
    description:
      'One tip per line, e.g. "Arsenal v Chelsea, home win, 1.85, Sat 15:00 [Premier League] #vip"',
    maxLength: 10000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  text!: string;

  @ApiPropertyOptional({ description: 'League used when a line has none' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  defaultLeague?: string;

  @ApiPropertyOptional({
    description:
      'Admin confirmed: unknown teams/leagues are intentional, so they do not need review',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  acceptNewNames?: boolean;

  @ApiPropertyOptional({
    description: 'Mark every draft VIP unless the line says otherwise',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  defaultIsVip?: boolean;
}

export class DraftTipFieldsDto {
  @ApiProperty({ nullable: true, type: String }) match!: string | null;
  @ApiProperty({ nullable: true, type: String }) homeTeam!: string | null;
  @ApiProperty({ nullable: true, type: String }) awayTeam!: string | null;
  @ApiProperty({ nullable: true, type: String }) league!: string | null;
  @ApiProperty({ nullable: true, type: String }) country!: string | null;
  @ApiProperty({ nullable: true, type: String }) pick!: string | null;
  @ApiProperty({ nullable: true, type: String }) category!: string | null;
  @ApiProperty({ nullable: true, type: Number }) odds!: number | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  kickoffTime!: string | null;
  @ApiProperty() isVip!: boolean;
}

export class DraftConfidenceDto {
  @ApiProperty() homeTeam!: number;
  @ApiProperty() awayTeam!: number;
  @ApiProperty() league!: number;
  @ApiProperty() pick!: number;
  @ApiProperty() odds!: number;
  @ApiProperty() kickoffTime!: number;
}

export class DraftSuggestionDto {
  @ApiProperty({ enum: ['homeTeam', 'awayTeam', 'league'] }) field!: string;
  @ApiProperty() value!: string;
  @ApiProperty({ description: '0..1 similarity' }) score!: number;
}

export class DraftDto {
  @ApiProperty() line!: string;
  @ApiProperty({
    description: 'No errors and nothing to review: ready to post as is',
  })
  ok!: boolean;
  @ApiProperty({
    description:
      'A team or league is new or only similar to a known one: confirm first',
  })
  needsReview!: boolean;
  @ApiProperty({ type: () => DraftSuggestionDto, isArray: true })
  suggestions!: DraftSuggestionDto[];
  @ApiProperty({ type: () => DraftTipFieldsDto }) tip!: DraftTipFieldsDto;
  @ApiProperty({
    type: () => DraftConfidenceDto,
    description: '0..1 per field',
  })
  confidence!: DraftConfidenceDto;
  @ApiProperty({ type: [String] }) errors!: string[];
  @ApiProperty({ type: [String] }) warnings!: string[];
}

export class ParseTipsResponseDto {
  @ApiProperty({ type: () => DraftDto, isArray: true }) drafts!: DraftDto[];
}

// --- bulk create ----------------------------------------------------------------

/** One row of a bulk create: the normal create fields + optional schedule. */
export class BulkTipRowDto extends CreateTipDto {
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description:
      'Publish later (must be in the future and before kickoff); omit = now',
  })
  @IsOptional()
  @IsDateString()
  publishAt?: string;
}

export class BulkCreateTipsDto {
  @ApiProperty({
    description:
      'Client-generated key (8-100 chars); resubmitting it returns the first result',
    example: 'b9f0c8a2-5d1e-4c55-9a77-0f4f2a6c2f10',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,100}$/)
  idempotencyKey!: string;

  @ApiPropertyOptional({
    default: false,
    description: 'false = all-or-nothing; true = create the valid rows only',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  partial?: boolean = false;

  @ApiProperty({ type: () => BulkTipRowDto, isArray: true, maxItems: BULK_MAX })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BULK_MAX)
  @IsObject({ each: true })
  tips!: Record<string, unknown>[];
}

export class BulkRowResultDto {
  @ApiProperty() index!: number;
  @ApiProperty() ok!: boolean;
  @ApiPropertyOptional({ format: 'uuid' }) id?: string;
  @ApiPropertyOptional({ type: [String] }) errors?: string[];
}

export class BulkCreateResponseDto {
  @ApiProperty() idempotencyKey!: string;
  @ApiProperty({ description: 'Tips actually created' }) created!: number;
  @ApiProperty({
    description: 'True when this is a replay of an earlier submit',
  })
  replayed!: boolean;
  @ApiProperty({ type: () => BulkRowResultDto, isArray: true })
  results!: BulkRowResultDto[];
}

// --- autocomplete ------------------------------------------------------------------

export class AutocompleteQueryDto {
  @ApiProperty({ enum: ['team', 'league', 'pick'] })
  @IsIn(['team', 'league', 'pick'])
  type!: 'team' | 'league' | 'pick';

  @ApiPropertyOptional({ description: 'Prefix/substring; empty = most used' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(60)
  q?: string;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(25)
  limit?: number = 10;
}

export class AutocompleteItemDto {
  @ApiProperty() value!: string;
  @ApiProperty({ description: 'Times used in our tips' }) uses!: number;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  lastUsedAt!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'team: usual league',
  })
  league?: string | null;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'team/league: country',
  })
  country?: string | null;
  @ApiPropertyOptional({ description: 'pick: market' })
  category?: string;
}

export class AutocompleteResponseDto {
  @ApiProperty({ enum: ['team', 'league', 'pick'] }) type!: string;
  @ApiProperty({ type: () => AutocompleteItemDto, isArray: true })
  items!: AutocompleteItemDto[];
}

// --- schedule ----------------------------------------------------------------------

export class ScheduleTipDto {
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description:
      'Future time to publish, or null to publish now (cancel schedule)',
  })
  @ValidateIf((o: ScheduleTipDto) => o.publishAt !== null)
  @IsDateString()
  publishAt!: string | null;
}

// --- bulk settle -------------------------------------------------------------------

export class SettleRowDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tipId!: string;

  @ApiProperty({ minimum: 0, maximum: 99 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99)
  homeScore!: number;

  @ApiProperty({ minimum: 0, maximum: 99 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99)
  awayScore!: number;

  @ApiPropertyOptional({
    enum: ['won', 'lost', 'void'],
    description: 'The admin-confirmed result. Required unless dryRun.',
  })
  @IsOptional()
  @IsIn(['won', 'lost', 'void'])
  status?: 'won' | 'lost' | 'void';

  @ApiPropertyOptional({
    description:
      'Tipster tips: the admin checked the real kickoff was after the tip was posted. Required for won/lost on a tipster tip.',
  })
  @IsOptional()
  @IsBoolean()
  kickoffConfirmed?: boolean;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  resultNotes?: string;
}

export class SettleBulkDto {
  @ApiProperty({ type: () => SettleRowDto, isArray: true, maxItems: BULK_MAX })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BULK_MAX)
  @ValidateNested({ each: true })
  @Type(() => SettleRowDto)
  rows!: SettleRowDto[];

  @ApiPropertyOptional({
    default: false,
    description:
      'true = only return suggestedStatus per row; nothing is written',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  dryRun?: boolean = false;
}

export class SettleRowResultDto {
  @ApiProperty({ format: 'uuid' }) tipId!: string;
  @ApiProperty() ok!: boolean;
  @ApiProperty({ nullable: true, enum: ['won', 'lost', 'void'] })
  suggestedStatus!: string | null;
  @ApiPropertyOptional({
    enum: ['won', 'lost', 'void'],
    description: 'Status now stored',
  })
  status?: string;
  @ApiPropertyOptional({
    description: 'Already settled with this status: nothing re-ran',
  })
  alreadySettled?: boolean;
  @ApiPropertyOptional() error?: string;
}

export class SettleBulkResponseDto {
  @ApiProperty() dryRun!: boolean;
  @ApiProperty({ type: () => SettleRowResultDto, isArray: true })
  results!: SettleRowResultDto[];
}
