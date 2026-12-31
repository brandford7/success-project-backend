import { ApiProperty } from '@nestjs/swagger';
import { User } from '../../users/entities/user.entity';
import { RefreshToken } from '../entities/refresh-token.entity';
import { IssuedTokens } from '../token.service';
import { deviceLabelFor } from '../device-label';
import { summarizeSubscription } from '../../subscriptions/entitlement';

/**
 * The public shape of a user.
 *
 * Built by explicit field-by-field assignment rather than spreading the
 * entity. That is deliberate: a spread (`{...user}`) silently carries whatever
 * columns happen to be loaded, which is how the password hash previously
 * reached clients. An allowlist cannot regress that way — a new sensitive
 * column is invisible here until someone adds it on purpose.
 */
export class PublicUserDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true })
  email!: string | null;

  @ApiProperty({ nullable: true })
  phoneNumber!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      'Email waiting for its verification link. Not usable to sign in until verified.',
  })
  pendingEmail!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      'Phone added from the profile (E.164). Contact only: not used to sign in.',
  })
  contactPhone!: string | null;

  @ApiProperty({
    description:
      'Whether contactPhone has been confirmed. Always false for now.',
  })
  contactPhoneVerified!: boolean;

  @ApiProperty({ type: [String], example: ['user'] })
  roles!: string[];

  @ApiProperty({ description: 'True while a subscription is active' })
  isVip!: boolean;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  vipExpiresAt!: Date | null;

  @ApiProperty({
    description:
      'May see VIP content now (active, or past_due inside its grace period). Same value as isVip.',
  })
  hasVipAccess!: boolean;

  @ApiProperty({
    nullable: true,
    description:
      'Live subscription summary, or null. status "past_due" with inGrace=true means: VIP stays on until accessEndsAt; prompt "Update payment".',
    example: {
      status: 'past_due',
      currentPeriodEnd: '2027-01-23T00:00:00.000Z',
      accessEndsAt: '2027-01-26T00:00:00.000Z',
      inGrace: true,
    },
  })
  subscription!: {
    status: string;
    currentPeriodEnd: Date;
    accessEndsAt: Date;
    inGrace: boolean;
  } | null;

  @ApiProperty({ description: 'Whether the email address is verified' })
  emailVerified!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  static from(user: User): PublicUserDto {
    const dto = new PublicUserDto();
    dto.id = user.id;
    dto.email = user.email;
    dto.phoneNumber = user.phoneNumber;
    dto.pendingEmail = user.pendingEmail ?? null;
    dto.contactPhone = user.contactPhone ?? null;
    dto.contactPhoneVerified =
      !!user.contactPhone && !!user.contactPhoneVerifiedAt;
    dto.roles = user.getRoleNames();
    dto.isVip = user.hasActiveVip();
    dto.vipExpiresAt = user.vipExpiresAt;
    dto.hasVipAccess = dto.isVip;
    dto.subscription = summarizeSubscription(user.vipAccess);
    dto.emailVerified = user.isEmailVerified();
    dto.createdAt = user.createdAt;
    return dto;
  }
}

/**
 * Login / register / refresh response.
 *
 * `accessToken` and `user` keep the exact names and semantics the deployed
 * Nuxt frontend already reads (`app/stores/auth.ts`). `refreshToken` and
 * `expiresIn` are additive, so existing clients are unaffected.
 */
export class AuthResponseDto {
  @ApiProperty({ description: 'Short-lived JWT for the Authorization header' })
  accessToken!: string;

  @ApiProperty({
    description:
      'Opaque, single-use refresh token. Exchange via POST /api/auth/refresh.',
  })
  refreshToken!: string;

  @ApiProperty({
    description: 'Access token lifetime in seconds',
    example: 900,
  })
  expiresIn!: number;

  @ApiProperty({ type: PublicUserDto })
  user!: PublicUserDto;

  static from(tokens: IssuedTokens, user: User): AuthResponseDto {
    const dto = new AuthResponseDto();
    dto.accessToken = tokens.accessToken;
    dto.refreshToken = tokens.refreshToken;
    dto.expiresIn = tokens.expiresIn;
    dto.user = PublicUserDto.from(user);
    return dto;
  }
}

/**
 * A single active session in the device list.
 *
 * Exposes only metadata — never `tokenHash`, which would make the listing
 * itself a credential disclosure.
 */
export class SessionDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Pass to DELETE /auth/sessions/:id',
  })
  id!: string;

  @ApiProperty({ nullable: true, description: 'Browser/app user agent' })
  userAgent!: string | null;

  @ApiProperty({ nullable: true })
  ipAddress!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  lastUsedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt!: Date;

  @ApiProperty({ description: 'True for the session making this request' })
  current!: boolean;

  @ApiProperty({ description: 'Same as current ("This device")' })
  isCurrent!: boolean;

  @ApiProperty({
    description: 'Friendly device label derived from the user agent',
    example: 'Chrome on Android',
  })
  deviceLabel!: string;

  static from(token: RefreshToken, current: boolean): SessionDto {
    const dto = new SessionDto();
    dto.id = token.id;
    dto.userAgent = token.userAgent;
    dto.ipAddress = token.ipAddress;
    dto.createdAt = token.createdAt;
    dto.lastUsedAt = token.lastUsedAt;
    dto.expiresAt = token.expiresAt;
    dto.current = current;
    dto.isCurrent = current;
    dto.deviceLabel = deviceLabelFor(token.userAgent);
    return dto;
  }
}

export class MessageResponseDto {
  @ApiProperty()
  message!: string;
}
