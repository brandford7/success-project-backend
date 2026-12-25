import { IsString, IsNotEmpty, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { trim } from '../../common/transformers';

export class LoginDto {
  @IsString()
  @IsNotEmpty({ message: 'Email or phone number is required' })
  @Transform(trim)
  @MaxLength(254)
  identifier!: string; // Can be email or phone

  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  @MaxLength(72, { message: 'Password must not exceed 72 characters' })
  password!: string;
}
