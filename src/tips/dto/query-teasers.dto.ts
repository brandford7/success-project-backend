import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Locked VIP teasers (GET /tips/teasers). Deliberately NO market/pick filter:
 * filtering teasers by market would reveal the hidden pick (e.g. "home win").
 */
export class QueryTeasersDto {
  @ApiPropertyOptional({
    description: 'First UTC day (YYYY-MM-DD), default today',
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Last UTC day (YYYY-MM-DD), default = startDate',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: 'Exact league name, case-insensitive' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  league?: string;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  limit?: number = 10;
}
