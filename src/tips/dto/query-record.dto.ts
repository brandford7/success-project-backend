import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export class QueryRecordDto {
  @ApiPropertyOptional({
    enum: ['free', 'all'],
    default: 'free',
    description:
      '"free" = free tips only. "all" includes VIP tips, honoured only for VIP members and admins (others get "free").',
  })
  @IsOptional()
  @IsIn(['free', 'all'])
  access?: 'free' | 'all' = 'free';

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number = 10;
}
