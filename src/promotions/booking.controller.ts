import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { clientCountry } from '../common/client-ip';
import { AppConfigService } from '../config/app-config.service';
import { hasVipAccess } from '../subscriptions/entitlement';
import { User } from '../users/entities/user.entity';
import { BookingCodesService } from './booking-codes.service';
import { RewardClaimsService } from './reward-claims.service';
import {
  AdminRewardClaimsQueryDto,
  BookingCodesQueryDto,
  CreateBookingCodeDto,
  CreateRewardClaimDto,
  RejectRewardClaimDto,
} from './booking.dto';
import { REWARD_CLAIM_THROTTLE } from './promotions.constants';

/** Public booking codes ("Load this slip"): country, date and VIP rules applied. */
@ApiTags('promotions')
@Controller('promotions/booking-codes')
export class BookingCodesController {
  constructor(
    private readonly svc: BookingCodesService,
    private readonly config: AppConfigService,
  ) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Live booking codes for one placement, grouped into slips. VIP codes only for VIP members.',
  })
  list(
    @Query() q: BookingCodesQueryDto,
    @Req() req: Request,
    @CurrentUser() user?: User | null,
  ) {
    return this.svc.listSlips({
      placement: q.placement,
      tipId: q.tipId ?? null,
      country: clientCountry(
        req,
        this.config.ssrProxySecret,
        this.config.trustCfIpCountry,
      ),
      vip: !!user && hasVipAccess(user),
    });
  }
}

/** Sign-up reward claims by the signed-in member (global JwtAuthGuard). */
@ApiTags('promotions')
@ApiBearerAuth('access-token')
@Controller('promotions/reward-claims')
export class RewardClaimsController {
  constructor(private readonly svc: RewardClaimsService) {}

  @Get('me')
  @ApiOperation({ summary: 'My sign-up reward requests and their status' })
  myClaims(@CurrentUser() user: User) {
    return this.svc.mine(user.id);
  }

  @Post()
  @Throttle(REWARD_CLAIM_THROTTLE)
  @ApiOperation({
    summary:
      'Ask for the 7 VIP days: bookmaker and account ID (reviewed by hand)',
  })
  submit(@CurrentUser() user: User, @Body() dto: CreateRewardClaimDto) {
    return this.svc.submit(user, dto);
  }
}

/** Booking codes admin (global JwtAuthGuard + RolesGuard; @Roles on class and handlers). */
@ApiTags('admin')
@ApiBearerAuth('access-token')
@Roles('admin')
@Controller('admin/promotions/booking-codes')
export class AdminBookingCodesController {
  constructor(private readonly svc: BookingCodesService) {}

  @Get()
  @Roles('admin')
  @ApiOperation({
    summary:
      "[admin] Today's booking codes (live and expired in the last 24 h)",
  })
  list() {
    return this.svc.adminList();
  }

  @Get('tips')
  @Roles('admin')
  @ApiOperation({
    summary: '[admin] Tips that can go in a slip (to play, next 48 h)',
  })
  tips() {
    return this.svc.pickerTips();
  }

  @Post()
  @Roles('admin')
  @ApiOperation({ summary: '[admin] Add a booking code' })
  create(@Body() dto: CreateBookingCodeDto) {
    return this.svc.create(dto);
  }

  @Delete(':id')
  @Roles('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '[admin] Delete a booking code' })
  async remove(@Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.svc.remove(id);
  }
}

/** Sign-up reward review (admin only). */
@ApiTags('admin')
@ApiBearerAuth('access-token')
@Roles('admin')
@Controller('admin/promotions/reward-claims')
export class AdminRewardClaimsController {
  constructor(private readonly svc: RewardClaimsService) {}

  @Get()
  @Roles('admin')
  @ApiOperation({
    summary: '[admin] Reward claims (pending first when filtered)',
  })
  list(@Query() q: AdminRewardClaimsQueryDto) {
    return this.svc.adminList(q.status, q.page ?? 1);
  }

  @Post(':id/approve')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[admin] Approve: adds 7 VIP days (audited) and emails the member',
  })
  approve(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.approve(admin.id, id);
  }

  @Post(':id/reject')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[admin] Reject with a reason (emailed to the member)',
  })
  reject(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RejectRewardClaimDto,
  ) {
    return this.svc.reject(admin.id, id, dto.reason);
  }
}
