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
  IsBoolean,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { TipStatus } from '../entities/tip.entity';
import { toBoolean } from '../../common/transformers';
import { TIP_MARKETS, type TipMarket } from '../market-hubs';

export const TIP_VIEWS = ['upcoming', 'results'] as const;
export type TipView = (typeof TIP_VIEWS)[number];

/** Where `search` looks: team names only (default) or team names and the league. */
/** Admin only: house tips (default), tipster tips, or both. Ignored for everyone else. */
export const TIP_SOURCES = ['house', 'tipster', 'all'] as const;
export type TipSource = (typeof TIP_SOURCES)[number];

export const TIP_SEARCH_IN = ['teams', 'teams_league'] as const;
export type TipSearchIn = (typeof TIP_SEARCH_IN)[number];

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

  /**
   * Fields `search` matches. `teams` (default) = the match text only, as the
   * public team search. `teams_league` also matches the league name (the admin
   * tips list: "Search teams or league"). Served by idx_tips_match_trgm and
   * idx_tips_league_trgm.
   */
  @IsOptional()
  @IsIn(TIP_SEARCH_IN)
  searchIn?: TipSearchIn;

  /**
   * Market hub filter (website /tips/market/<key>): matches the canonical
   * category + pick (see tips/market-hubs.ts). Unknown keys are rejected.
   */
  @IsOptional()
  @IsIn(TIP_MARKETS)
  market?: TipMarket;

  /**
   * Admin only (ignored for everyone else, who always get house tips):
   * `tipster` = tipster tips, `all` = both. Default `house`.
   */
  @IsOptional()
  @IsIn(TIP_SOURCES)
  source?: TipSource;

  /** Admin only: pending tips whose kickoff has passed (the settle queue). */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  needsResult?: boolean;
}
