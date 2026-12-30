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
import { AdminTipstersQueryDto, ReasonDto, StrikeDto } from './tipsters.dto';

/**
 * Tipster review (global JwtAuthGuard + RolesGuard). @Roles('admin') on the
 * class and on every handler. Tipster tips are settled with the existing admin
 * settle endpoints (PATCH /tips/:id/status, POST /admin/tips/settle-bulk); the
 * queue is GET /tips?source=tipster&needsResult=true.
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

  @Post(':id/name/approve')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '[admin] Approve a requested display-name change' })
  approveName(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.reviewName(admin, id, true);
  }

  @Post(':id/name/reject')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '[admin] Reject a requested display-name change' })
  rejectName(
    @CurrentUser() admin: User,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.reviewName(admin, id, false);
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
