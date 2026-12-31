import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  Get,
  Delete,
  Put,
  Param,
  UseGuards,
  Req,
  ParseUUIDPipe,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { PublicUserDto } from './dto/auth-response.dto';

import { User } from '../users/entities/user.entity';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { Public } from '../common/decorators/public.decorator';
import { rateLimitIp } from '../common/client-ip';
import { AppConfigService } from '../config/app-config.service';
import {
  KeyedRateLimiter,
  RateLimitedException,
} from '../common/keyed-rate-limiter';
import {
  REFRESH_FAILURE_WEIGHT,
  REFRESH_LIMITS,
  REFRESH_TOKEN_LIMIT,
  REFRESH_TOKEN_TTL_MS,
  refreshIpKey,
} from '../common/throttler.config';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ChangeEmailDto } from './dto/change-email.dto';
import { ContactPhoneDto } from './dto/contact-phone.dto';
import type { RequestContext } from './token.service';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import {
  AuthResponseDto,
  MessageResponseDto,
  SessionDto,
} from './dto/auth-response.dto';

function contextFrom(req: Request): RequestContext {
  return {
    userAgent: req.get('user-agent') ?? null,
    // `req.ip` already honours Express's `trust proxy` setting, configured
    // in main.ts from the validated TRUST_PROXY_HOPS value — so this is the
    // real client IP in production and the socket IP everywhere else.
    ipAddress: req.ip ?? null,
  };
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly limiter: KeyedRateLimiter,
    private readonly config: AppConfigService,
  ) {}

  @Post('register')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  // Tighter than the global tiers (100/min): account creation is the
  // highest-value target for automated abuse. 15/min (not 5) because many
  // users share one carrier-grade-NAT IP (a launch campaign easily puts >5
  // sign-ups a minute behind one address); the hourly cap (100) still bounds
  // a bot to ~2 accounts/min sustained per IP.
  @Throttle({
    default: { limit: 15, ttl: 60_000 },
    long: { limit: 100, ttl: 3_600_000 },
  })
  @ApiOperation({ summary: 'Register with email or phone' })
  @ApiCreatedResponse({ type: AuthResponseDto })
  async register(@Body() registerDto: RegisterDto, @Req() req: Request) {
    return this.authService.register(registerDto, contextFrom(req));
  }

  @Post('login')
  @Public()
  @HttpCode(HttpStatus.OK)
  // 30/min per IP (was 8): a shared mobile-carrier IP routinely has more than
  // 8 people logging in within a minute. Password guessing against ONE
  // account is stopped by the per-account lockout, independent of the IP;
  // this ceiling is for credential stuffing across many accounts (and bcrypt
  // already caps a process at ~10 logins/s).
  @Throttle({
    default: { limit: 30, ttl: 60_000 },
    short: { limit: 20, ttl: 10_000 },
  })
  @ApiOperation({ summary: 'Log in with email/phone + password' })
  @ApiOkResponse({ type: AuthResponseDto })
  async login(@Body() loginDto: LoginDto, @Req() req: Request) {
    return this.authService.login(loginDto, contextFrom(req));
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Current authenticated user' })
  @ApiOkResponse({ type: PublicUserDto })
  getProfile(@CurrentUser() user: User): PublicUserDto {
    return PublicUserDto.from(user);
  }

  @Post('me/email')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  // 10/hour per IP plus 3/hour per signed-in user (below): each request
  // sends an email, so it must not become a way to mail-bomb an address.
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @ApiOperation({
    summary: 'Add an email or start changing it',
    description:
      'Needs the current password. The address is held as pendingEmail and a verification link is sent to it; it becomes the sign-in email only once verified.',
  })
  @ApiOkResponse({ type: PublicUserDto })
  async requestEmailChange(
    @CurrentUser() user: User,
    @Body() dto: ChangeEmailDto,
  ): Promise<PublicUserDto> {
    const perUser = await this.limiter.hit(
      'email-change-user',
      user.id,
      3,
      3_600_000,
    );
    if (perUser.blocked) {
      throw new RateLimitedException(perUser.retryAfterSeconds);
    }
    return this.authService.requestEmailChange(user.id, dto);
  }

  @Delete('me/pending-email')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a pending email change' })
  @ApiOkResponse({ type: PublicUserDto })
  async cancelPendingEmail(@CurrentUser() user: User): Promise<PublicUserDto> {
    return this.authService.cancelPendingEmail(user.id);
  }

  @Put('me/phone')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  // Checks the password with bcrypt: same ceiling as change-password.
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Save a contact phone number',
    description:
      'Needs the current password. Stored in E.164 as contactPhone; not verified, not unique and not used to sign in.',
  })
  @ApiOkResponse({ type: PublicUserDto })
  async setContactPhone(
    @CurrentUser() user: User,
    @Body() dto: ContactPhoneDto,
  ): Promise<PublicUserDto> {
    return this.authService.setContactPhone(user.id, dto);
  }

  @Delete('me/phone')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove the contact phone number' })
  @ApiOkResponse({ type: PublicUserDto })
  async removeContactPhone(@CurrentUser() user: User): Promise<PublicUserDto> {
    return this.authService.removeContactPhone(user.id);
  }

  @Post('refresh')
  @Public()
  @HttpCode(HttpStatus.OK)
  // Sized for carrier-grade NAT (see REFRESH_LIMITS). All three tiers are
  // overridden: the global `short` tier (10 / 10 s) would otherwise still cap
  // the route. The `default` tier uses refreshIpKey so failed attempts can be
  // charged to the very same counter.
  @Throttle({
    short: REFRESH_LIMITS.short,
    default: {
      ...REFRESH_LIMITS.default,
      generateKey: (_ctx, tracker) => refreshIpKey(tracker),
    },
    long: REFRESH_LIMITS.long,
  })
  @ApiOperation({
    summary: 'Exchange a refresh token for a new access/refresh pair',
    description:
      'Single-use: the submitted token is revoked and a new one issued. ' +
      'Presenting an already-used token revokes every token descended from ' +
      'it (409/403) and forces re-authentication.',
  })
  @ApiOkResponse({ type: AuthResponseDto })
  async refreshTokens(@Body() dto: RefreshTokenDto, @Req() req: Request) {
    // Token-level limit (cannot be evaded by changing IP or headers): one
    // refresh token is single-use, so a handful of presentations per minute
    // (retry, second tab) is legitimate and anything above is replay/abuse.
    const perToken = await this.limiter.hit(
      'refresh-token',
      dto.refreshToken,
      REFRESH_TOKEN_LIMIT,
      REFRESH_TOKEN_TTL_MS,
    );
    if (perToken.blocked) {
      throw new RateLimitedException(perToken.retryAfterSeconds);
    }
    try {
      return await this.authService.refreshTokens(
        dto.refreshToken,
        contextFrom(req),
      );
    } catch (error) {
      // A rejected token (unknown / expired / reused) costs the IP extra
      // hits on the same counter ThrottlerGuard uses, so guessing from one
      // IP is throttled long before the shared-NAT ceiling matters for
      // honest users. Server-side failures (5xx) are never charged.
      if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
      ) {
        await this.limiter.penalize(
          refreshIpKey(rateLimitIp(req, this.config.ssrProxySecret)),
          REFRESH_LIMITS.default.limit,
          REFRESH_LIMITS.default.ttl,
          'default',
          REFRESH_FAILURE_WEIGHT - 1,
        );
      }
      throw error;
    }
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Log out the current device' })
  @ApiOkResponse({ type: MessageResponseDto })
  async logout(@Body() dto: RefreshTokenDto) {
    return this.authService.logout(dto.refreshToken);
  }

  @Post('logout-all')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke every session on every device' })
  @ApiOkResponse({ type: MessageResponseDto })
  async logoutAll(@CurrentUser() user: User) {
    return this.authService.logoutAllDevices(user.id);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List active sessions/devices' })
  @ApiOkResponse({ type: SessionDto, isArray: true })
  async listSessions(@CurrentUser() user: User) {
    // "This device" comes from the access token's `sid` claim (its
    // refresh-token family); no token is ever read from or returned in a GET.
    return this.authService.listSessions(user.id, undefined, user.sessionId);
  }

  @Delete('sessions/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke one session by id (must be your own)' })
  @ApiNoContentResponse()
  async revokeSession(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) sessionId: string,
  ) {
    await this.authService.revokeSession(user.id, sessionId);
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Change password (signs out all other sessions)' })
  @ApiOkResponse({ type: MessageResponseDto })
  async changePassword(
    @CurrentUser() user: User,
    @Body() changePasswordDto: ChangePasswordDto,
  ) {
    return this.authService.changePassword(user.id, changePasswordDto);
  }

  @Post('forgot-password')
  @Public()
  @HttpCode(HttpStatus.OK)
  // Per IP 20/hour (was 3: three people behind one carrier IP could not all
  // reset in an hour). Mail-bombing one victim is limited per TARGET address
  // instead (3/hour, below), which no IP rotation can evade.
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @ApiOperation({ summary: 'Request a password reset email' })
  @ApiOkResponse({ type: MessageResponseDto })
  async forgotPassword(
    @Body() forgotPasswordDto: ForgotPasswordDto,
    @Req() req: Request,
  ) {
    const perTarget = await this.limiter.hit(
      'forgot-password-email',
      forgotPasswordDto.email.toLowerCase().trim(),
      3,
      3_600_000,
    );
    if (perTarget.blocked) {
      // Same body as the normal path: no signal about whether the address
      // exists or was recently used, and no extra mail is sent.
      return {
        message: 'If that email exists, a password reset link has been sent.',
      };
    }
    return this.authService.forgotPassword(forgotPasswordDto, contextFrom(req));
  }

  @Post('reset-password')
  @Public()
  @HttpCode(HttpStatus.OK)
  // 20/hour per IP (was 5): needs a valid single-use emailed token, so it is
  // not a guessing surface; the ceiling only has to survive a shared IP.
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @ApiOperation({ summary: 'Reset password using the emailed token' })
  @ApiOkResponse({ type: MessageResponseDto })
  async resetPassword(@Body() resetPasswordDto: ResetPasswordDto) {
    return this.authService.resetPassword(resetPasswordDto);
  }

  @Post('resend-verification')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  // 10/hour per IP (was 3) plus 3/hour per signed-in user (below).
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @ApiOperation({ summary: 'Resend the email verification link' })
  @ApiOkResponse({ type: MessageResponseDto })
  async resendVerification(@CurrentUser() user: User) {
    const perUser = await this.limiter.hit(
      'resend-verification-user',
      user.id,
      3,
      3_600_000,
    );
    if (perUser.blocked) {
      throw new RateLimitedException(perUser.retryAfterSeconds);
    }
    return this.authService.resendVerification(user.id);
  }

  @Post('verify-email')
  @Public()
  @HttpCode(HttpStatus.OK)
  // 30/hour per IP (was 10): needs a valid emailed token (not guessable).
  @Throttle({ default: { limit: 30, ttl: 3_600_000 } })
  @ApiOperation({ summary: 'Verify an email address using the emailed token' })
  @ApiOkResponse({ type: MessageResponseDto })
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.authService.verifyEmail(dto.token);
  }
}
