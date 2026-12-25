import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class IncrementPickUsageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  category!: string;
}
