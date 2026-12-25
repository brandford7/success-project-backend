// dto/update-tip-status.dto.ts
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { TipStatus } from '../entities/tip.entity';

export class UpdateTipStatusDto {
  @IsEnum(TipStatus)
  status!: TipStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  resultNotes?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99)
  homeScore?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99)
  awayScore?: number;
}
