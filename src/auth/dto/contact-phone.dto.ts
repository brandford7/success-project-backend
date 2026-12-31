import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import { E164, PHONE_FORMAT_MESSAGE, toE164 } from '../../common/phone';

/** PUT /auth/me/phone: save a contact phone (not verified, not for sign-in). */
export class ContactPhoneDto {
  @IsString()
  @IsNotEmpty({ message: 'Phone number is required' })
  @Matches(E164, { message: PHONE_FORMAT_MESSAGE })
  @Transform(toE164)
  phoneNumber!: string;

  @IsString()
  @IsNotEmpty({ message: 'Current password is required' })
  @MaxLength(72)
  currentPassword!: string;
}
