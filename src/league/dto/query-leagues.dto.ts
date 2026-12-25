import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class SearchLeaguesDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class CountryLeaguesDto {
  @IsString()
  @MaxLength(100)
  country!: string;
}

export class PopularLeaguesDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;
}
