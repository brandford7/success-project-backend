import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { PredictedOutcome } from '../entities/prediction.entity';

export class SubmitPredictionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tipId!: string;

  @ApiProperty({
    enum: [PredictedOutcome.WIN, PredictedOutcome.LOSE],
    description:
      '"win" or "lose". "void" is no longer accepted: a voided match scores nothing either way.',
  })
  @IsIn([PredictedOutcome.WIN, PredictedOutcome.LOSE], {
    message:
      'predictedOutcome must be "win" or "lose" (a void call can never earn points)',
  })
  predictedOutcome!: PredictedOutcome;

  @ApiProperty({
    required: false,
    description: 'Optional exact-scoreline guess',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99)
  @ValidateIf((o: SubmitPredictionDto) => o.predictedAwayScore !== undefined)
  predictedHomeScore?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99)
  @ValidateIf((o: SubmitPredictionDto) => o.predictedHomeScore !== undefined)
  predictedAwayScore?: number;
}
