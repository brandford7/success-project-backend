import { Transform } from 'class-transformer';
import { trimLower } from '../../common/transformers';
import { E164, PHONE_FORMAT_MESSAGE, toE164 } from '../../common/phone';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

// RegisterDto stays as is (no roleNames field)
export class RegisterDto {
  @ValidateIf((o: RegisterDto) => !o.phoneNumber)
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @IsNotEmpty({ message: 'Email or phone number is required' })
  @Transform(trimLower)
  @MaxLength(254)
  email?: string;

  @ValidateIf((o: RegisterDto) => !o.email)
  @IsString()
  @IsNotEmpty({ message: 'Email or phone number is required' })
  // any country, stored in canonical E.164 so uniqueness holds however it was typed
  @Matches(E164, { message: PHONE_FORMAT_MESSAGE })
  @Transform(toE164)
  phoneNumber?: string;

  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  // bcrypt silently ignores bytes past 72, so cap there instead of accepting
  // a longer password that is not actually fully hashed.
  @MaxLength(72, { message: 'Password must not exceed 72 characters' })
  @Matches(/((?=.*\d)|(?=.*\W+))(?![.\n])(?=.*[A-Z])(?=.*[a-z]).*$/, {
    message:
      'Password must contain uppercase, lowercase, and number/special character',
  })
  password!: string;
}
