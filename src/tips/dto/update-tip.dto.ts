import { Transform, Type } from 'class-transformer';
import { trim } from '../../common/transformers';
import { IsMatchString } from './is-match.validator';
import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsBoolean,
  IsDateString,
  Min,
  Max,
  MaxLength,
  IsEnum,
} from 'class-validator';
import { TipStatus } from '../entities/tip.entity';

export class UpdateTipDto {
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(200)
  @IsMatchString()
  match?: string;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(100)
  league?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  country?: string;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(200)
  pick?: string;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(50)
  category?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1.01)
  @Max(100)
  @IsOptional()
  odds?: number;

  @IsString()
  @IsOptional()
  @MaxLength(1000)
  reasoning?: string;

  @IsDateString()
  @IsOptional()
  kickoffTime?: string;

  @IsBoolean()
  @IsOptional()
  isVip?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Result notes must not exceed 500 characters' })
  @Transform(trim)
  resultNotes?: string;

  @IsOptional()
  @IsEnum(TipStatus)
  status?: TipStatus;
}
