import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { TipstersService } from './tipsters.service';
import {
  AdminTipstersQueryDto,
  CorrectOddsDto,
  HideReasoningDto,
  ReasonDto,
  SettleChecksDto,
  StrikeDto,
} from './tipsters.dto';

/**
 * Tipster review (global JwtAuthGuard + RolesGuard). @Roles('admin') on the
 * class and on every handler. Tipster tips are settled with the existing admin
 * settle endpoints (PATCH /tips/:id/status, POST /admin/tips/settle-bulk); the
 * queue is GET /tips?source=tipster&needsResult=true. Won/lost on a tipster
 * tip needs kickoffConfirmed: true (the settle page asks whether the real
 * kickoff was after posting); POST tips/checks gives the late-post warnings.
 */
@ApiTags('admin')
@ApiBearerAuth('access-token')
@Roles('admin')
@Controller('admin/tipsters')
export class AdminTipstersController {
  constructor(private readonly svc: TipstersService) {}

  @Get()
  @Roles('admin')
  @ApiOperation({ summary: '[admin] Tipsters and applications, by status' })
  list(@Query() q: AdminTipstersQueryDto) {
    return this.svc.adminList(q);
  }

  @Get(':id')
  @Roles('admin')
  @ApiOperation({
    summary: '[admin] One tipster with contact, stats and recent tips',
  })
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.adminGet(id);
  }

  @Post(':id/approve')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[admin] Approve an application (grants the tipster role)',
  })
  approve(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.approve(admin, id);
  }

  @Post(':id/reject')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[admin] Reject an application (reason shown to the applicant)',
  })
  reject(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.svc.reject(admin, id, dto.reason);
  }

  @Post(':id/suspend')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '[admin] Suspend a tipster (hides the profile and tips; removes the role)',
  })
  suspend(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.svc.suspend(admin, id, dto.reason);
  }

  @Post(':id/reinstate')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '[admin] Reinstate a suspended tipster' })
  reinstate(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.reinstate(admin, id);
  }

  @Post(':id/changes/approve')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[admin] Approve waiting profile changes (name, bio, leagues)',
  })
  approveChanges(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.reviewChanges(admin, id, true);
  }

  @Post(':id/changes/reject')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[admin] Reject waiting profile changes (name, bio, leagues)',
  })
  rejectChanges(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.reviewChanges(admin, id, false);
  }

  @Post('tips/checks')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '[admin] Settle checks for tipster tips: posted time, kickoff, late-post warnings',
  })
  settleChecks(@Body() dto: SettleChecksDto) {
    return this.svc.settleChecks(dto.ids);
  }

  @Post('tips/:tipId/odds')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[admin] Correct a tipster tip to the real odds (logged, shown)',
  })
  correctOdds(
    @CurrentUser() admin: User,
    @Param('tipId', new ParseUUIDPipe()) tipId: string,
    @Body() dto: CorrectOddsDto,
  ) {
    return this.svc.correctOdds(admin, tipId, dto.odds, dto.reason);
  }

  @Post('tips/:tipId/hide-reasoning')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '[admin] Hide the reasoning of a tipster tip (logged; shown as "Reasoning hidden by admin")',
  })
  hideReasoning(
    @CurrentUser() admin: User,
    @Param('tipId', new ParseUUIDPipe()) tipId: string,
    @Body() dto: HideReasoningDto,
  ) {
    return this.svc.hideReasoning(admin, tipId, dto.reason);
  }

  @Post('tips/:tipId/strike')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '[admin] Void a tipster tip as posted after kick-off / wrong fixture and record a strike',
  })
  strike(
    @CurrentUser() admin: User,
    @Param('tipId', new ParseUUIDPipe()) tipId: string,
    @Body() dto: StrikeDto,
  ) {
    return this.svc.strike(admin, tipId, dto.reason);
  }
}
