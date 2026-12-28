import {
  IsEmail,
  IsString,
  IsNotEmpty,
  MinLength,
  MaxLength,
  ValidateIf,
  Matches,
  IsArray,
  IsOptional,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { trimLower } from '../../common/transformers';
import { E164, PHONE_FORMAT_MESSAGE, toE164 } from '../../common/phone';

export class CreateUserDto {
  @ValidateIf((o: CreateUserDto) => !o.phoneNumber)
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @IsNotEmpty({ message: 'Email or phone number is required' })
  @Transform(trimLower)
  email?: string;

  @ValidateIf((o: CreateUserDto) => !o.email)
  @IsString()
  @IsNotEmpty({ message: 'Email or phone number is required' })
  @Matches(E164, { message: PHONE_FORMAT_MESSAGE })
  @Transform(toE164)
  phoneNumber?: string | null;

  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @MaxLength(72, { message: 'Password must not exceed 72 characters' })
  @Matches(/((?=.*\d)|(?=.*\W+))(?![.\n])(?=.*[A-Z])(?=.*[a-z]).*$/, {
    message:
      'Password must contain uppercase, lowercase, and number/special character',
  })
  password!: string;

  //  Add roleNames (optional, defaults to ['user'] in service)
  @IsOptional()
  @IsArray({ message: 'Role names must be an array' })
  @IsString({ each: true, message: 'Each role name must be a string' })
  roleNames?: string[];
}
