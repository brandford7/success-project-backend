import {
  IsOptional,
  IsEnum,
  IsInt,
  Min,
  Max,
  IsDateString,
  IsString,
  MaxLength,
  IsIn,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { TipStatus } from '../entities/tip.entity';

export const TIP_VIEWS = ['upcoming', 'results'] as const;
export type TipView = (typeof TIP_VIEWS)[number];

export class QueryTipsDto {
  @IsOptional()
  @IsEnum(TipStatus)
  status?: TipStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @IsOptional()
  // No @IsBoolean here yet, let's transform first
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return undefined;
  })
  isVip?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  league?: string;

  /** Accepted for frontend compatibility (the type declares it); tips have no country column, so it is ignored. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  /**
   * Tab preset. `upcoming` = status pending, soonest kickoff first.
   * `results` = status won/lost/void, most recent kickoff first. An explicit
   * `status` narrows it further (it must belong to the view, else no rows).
   * Without `view`, the feed is ordered soonest first unless `status` is a
   * settled status (won/lost/void), which orders most recent first.
   */
  @IsOptional()
  @IsIn(TIP_VIEWS)
  view?: TipView;

  /** Team / match text search (case-insensitive, substring; 2-60 chars). */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(60)
  search?: string;
}
