import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { TipstersService } from './tipsters.service';
import {
  ApplyTipsterDto,
  ListTipstersQueryDto,
  PageQueryDto,
  TipsterTipDto,
  UpdateTipsterDto,
  UpdateTipsterTipDto,
} from './tipsters.dto';

/**
 * Tipster marketplace (stage 1, free tips). Global JwtAuthGuard + RolesGuard:
 * the /me routes need a signed-in user; posting and editing tips also need the
 * "tipster" role AND an active profile (re-checked in the service on every
 * call). Public routes list active tipsters only and never return a user id,
 * email or phone number. Static paths come before ":handle".
 */
@ApiTags('tipsters')
@Controller('tipsters')
export class TipstersController {
  constructor(private readonly svc: TipstersService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary:
      'Active tipsters with level-stake stats; ranked (10+ settled tips) first, then "New"',
  })
  list(@Query() q: ListTipstersQueryDto) {
    return this.svc.listPublic(q.sort ?? 'winRate', q.page ?? 1, q.limit ?? 20);
  }

  @Get('sitemap')
  @Public()
  @ApiOperation({
    summary: 'Active tipster handles with last change, for the sitemap',
  })
  sitemap() {
    return this.svc.sitemap();
  }

  @Post('apply')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Apply to become a tipster (verified email needed)',
  })
  apply(@CurrentUser() user: User, @Body() dto: ApplyTipsterDto) {
    return this.svc.apply(user, dto);
  }

  @Get('me')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'My application or tipster profile, stats and daily count',
  })
  me(@CurrentUser() user: User) {
    return this.svc.getMine(user);
  }

  @Patch('me')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Edit my profile (handle only before approval)' })
  updateMe(@CurrentUser() user: User, @Body() dto: UpdateTipsterDto) {
    return this.svc.updateMine(user, dto);
  }

  @Post('me/tips')
  @Roles('tipster')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'Post a free tip (max 10 per UTC day)' })
  postTip(@CurrentUser() user: User, @Body() dto: TipsterTipDto) {
    return this.svc.postTip(user, dto);
  }

  @Get('me/tips')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'My upcoming tips and my settled tips (paginated)' })
  myTips(@CurrentUser() user: User, @Query() q: PageQueryDto) {
    return this.svc.listMyTips(user, q.page ?? 1, q.limit ?? 20);
  }

  @Patch('me/tips/:id')
  @Roles('tipster')
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Edit my pending tip (until 5 minutes before kickoff)',
  })
  updateTip(
    @CurrentUser() user: User,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateTipsterTipDto,
  ) {
    return this.svc.updateTip(user, id, dto);
  }

  @Post('me/tips/:id/withdraw')
  @Roles('tipster')
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Withdraw my tip (within 10 minutes of posting, before the lock; never deleted)',
  })
  withdrawTip(
    @CurrentUser() user: User,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.withdrawTip(user, id);
  }

  @Get(':handle')
  @Public()
  @ApiOperation({
    summary: 'Public tipster profile: stats, upcoming tips, settled history',
  })
  profile(@Param('handle') handle: string, @Query() q: PageQueryDto) {
    return this.svc.getPublic(handle, q.page ?? 1, q.limit ?? 20);
  }
}
