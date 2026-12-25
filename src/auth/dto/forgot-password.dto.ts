import { Transform } from 'class-transformer';
import { trimLower } from '../../common/transformers';
import { IsEmail, IsNotEmpty, MaxLength } from 'class-validator';

export class ForgotPasswordDto {
  @Transform(trimLower)
  @IsEmail()
  @IsNotEmpty()
  @MaxLength(254)
  email!: string;
}
