import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { NotificationsService } from './notifications.service';
import {
  BroadcastAcceptedDto,
  BroadcastVipTipsDto,
  NotificationConfigDto,
  PreferencesDto,
  PushSubscriptionViewDto,
  SubscribeDto,
  TestPushResultDto,
  UnsubscribeDto,
  UpdatePreferencesDto,
} from './dto/notifications.dto';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

const HOUR = 3_600_000;

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('config')
  @Public()
  @ApiOperation({
    summary: 'Whether web push is enabled + the VAPID public key',
  })
  @ApiOkResponse({ type: NotificationConfigDto })
  config(): NotificationConfigDto {
    return this.notifications.getConfig();
  }

  @Post('subscribe')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 20, ttl: HOUR } })
  @ApiOperation({
    summary: 'Register this browser/device for push (upsert by endpoint)',
  })
  @ApiBadRequestResponse({
    description:
      'Invalid subscription shape, non-https endpoint, or a host that is not a supported push service',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token' })
  @ApiTooManyRequestsResponse({
    description: 'Too many subscribe requests (20/hour per client)',
  })
  @ApiServiceUnavailableResponse({
    description: 'Web push is not enabled on this server',
  })
  @ApiCreatedResponse({ type: PushSubscriptionViewDto })
  subscribe(
    @CurrentUser() user: User,
    @Body() dto: SubscribeDto,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.notifications.subscribe(user.id, dto, userAgent);
  }

  @Delete('subscribe')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 20, ttl: HOUR } })
  @ApiOperation({
    summary: 'Remove this device (by endpoint); idempotent, own devices only',
  })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token' })
  @ApiTooManyRequestsResponse({
    description: 'Too many requests (20/hour per client)',
  })
  @ApiNoContentResponse()
  async unsubscribe(
    @CurrentUser() user: User,
    @Body() dto: UnsubscribeDto,
  ): Promise<void> {
    await this.notifications.unsubscribe(user.id, dto.endpoint);
  }

  @Get('subscriptions')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'My devices (safe fields only; no endpoint or keys)',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests' })
  @ApiOkResponse({ type: PushSubscriptionViewDto, isArray: true })
  list(@CurrentUser() user: User) {
    return this.notifications.listSubscriptions(user.id);
  }

  @Get('preferences')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'My notification preferences (defaults if never saved)',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests' })
  @ApiOkResponse({ type: PreferencesDto })
  getPreferences(@CurrentUser() user: User) {
    return this.notifications.getPreferences(user.id);
  }

  @Put('preferences')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Update preferences (any subset; merged)' })
  @ApiBadRequestResponse({
    description: 'Invalid hour (0-23) or unknown IANA timezone',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests (10/min)' })
  @ApiOkResponse({ type: PreferencesDto })
  updatePreferences(
    @CurrentUser() user: User,
    @Body() dto: UpdatePreferencesDto,
  ) {
    return this.notifications.updatePreferences(user.id, dto);
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 3, ttl: HOUR } })
  @ApiOperation({ summary: 'Send a test notification to my devices (3/hour)' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token' })
  @ApiTooManyRequestsResponse({
    description: 'More than 3 test notifications in an hour',
  })
  @ApiServiceUnavailableResponse({
    description: 'Web push is not enabled on this server',
  })
  @ApiOkResponse({ type: TestPushResultDto })
  test(@CurrentUser() user: User) {
    return this.notifications.sendTest(user.id);
  }

  @Post('admin/broadcast-vip-tips')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('admin')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 2, ttl: HOUR } })
  @ApiOperation({
    summary: '[admin] Notify VIP holders that new VIP tips are available',
  })
  @ApiBadRequestResponse({ description: 'Invalid body' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token' })
  @ApiForbiddenResponse({ description: 'Admin role required' })
  @ApiTooManyRequestsResponse({
    description: 'More than 2 broadcasts per hour',
  })
  @ApiServiceUnavailableResponse({
    description: 'Web push is not enabled on this server',
  })
  @ApiAcceptedResponse({ type: BroadcastAcceptedDto })
  broadcast(@CurrentUser() admin: User, @Body() dto: BroadcastVipTipsDto) {
    return this.notifications.broadcastNewVipTips(
      admin.id,
      dto.count ?? null,
      dto.dedupeToken,
    );
  }
}
