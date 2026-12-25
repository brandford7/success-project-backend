import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsDateString,
  IsBoolean,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { trim, toBoolean } from '../../common/transformers';
import { IsMatchString } from './is-match.validator';

export class CreateTipDto {
  @IsString()
  @IsNotEmpty({ message: 'Match name is required' })
  @MaxLength(200, { message: 'Match name must not exceed 200 characters' })
  @IsMatchString()
  @Transform(trim)
  match!: string;

  @IsString()
  @IsNotEmpty({ message: 'League is required' })
  @MaxLength(100, { message: 'League name must not exceed 100 characters' })
  @Transform(trim)
  league!: string;

  @IsString()
  @IsOptional() // Add country field (optional)
  @MaxLength(100)
  country?: string;

  @IsString()
  @IsNotEmpty({ message: 'Pick/prediction is required' })
  @MaxLength(200, { message: 'Pick must not exceed 200 characters' })
  @Transform(trim)
  pick!: string;

  @IsString()
  @IsNotEmpty({ message: 'Category is required' })
  @MaxLength(200, { message: 'Category must not exceed 200 characters' })
  @Transform(trim)
  category!: string;

  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'Odds must be a valid number with max 2 decimal places' },
  )
  @Type(() => Number)
  @Min(1.01, { message: 'Odds must be at least 1.01' })
  @Max(100, { message: 'Odds must not exceed 100' })
  odds!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Reasoning must not exceed 1000 characters' })
  @Transform(trim)
  reasoning?: string;

  @IsDateString({}, { message: 'Kickoff time must be a valid ISO 8601 date' })
  kickoffTime!: string;

  @IsOptional()
  // NOT `@Type(() => Boolean)`: Boolean('false') === true, so a client
  // sending isVip:"false" would have created a premium tip.
  @Transform(toBoolean)
  @IsBoolean()
  isVip?: boolean = false;
}
