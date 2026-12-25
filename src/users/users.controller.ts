import {
  Controller,
  Delete,
  Body,
  Param,
  UseGuards,
  Get,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
  Query,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { User } from './entities/user.entity';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { UsersService } from './users.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { UpdateUserRolesDto } from './dto/update-user-roles.dto';
import { QueryUsersDto } from './dto/query-users.dto';
import { GrantVipDto } from './dto/grant-vip.dto';
import { SkipThrottle } from '@nestjs/throttler';
import { PublicUserDto } from '../auth/dto/auth-response.dto';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { SubscriptionExpiryService } from '../subscriptions/subscription-expiry.service';
import { SubscriptionAuditAction } from '../subscriptions/entities/subscription-audit-log.entity';
import { ApiNoContentResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  AdminUserDto,
  PaginatedAdminUsersDto,
  VipStatsDto,
  CheckExpiredResponseDto,
  Subscription,
} from '../common/dto/response-schemas.dto';

@ApiTags('users')
@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard)
@SkipThrottle()
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly subscriptionExpiryService: SubscriptionExpiryService,
  ) {}

  @Get('me')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'My profile' })
  @ApiOkResponse({ type: PublicUserDto })
  getMe(@CurrentUser() user: User): PublicUserDto {
    // Allowlisted DTO, not the raw entity — see PublicUserDto for why that
    // distinction matters (it's what previously let the bcrypt hash leak).
    return PublicUserDto.from(user);
  }

  @Get()
  @Roles('admin')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] List users, paginated + searchable' })
  @ApiOkResponse({ type: PaginatedAdminUsersDto })
  async getAllUsers(@Query() query: QueryUsersDto) {
    return this.usersService.getAllUsers({
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      search: query.search,
    });
  }

  @Get('search')
  @Roles('admin')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] Quick user search' })
  @ApiOkResponse({ type: AdminUserDto, isArray: true })
  async searchUsers(@Query('q') query: string) {
    return this.usersService.searchUsers(query);
  }

  // ---------------------------------------------------------------------------
  // VIP — admin only.
  //
  // SECURITY FIX: this controller previously also exposed
  // `POST /users/me/upgrade-vip`, which called `grantVip` directly against
  // the caller's own id with **no payment check at all** (the source even
  // had a `// TODO: Add payment verification here` next to it) — any
  // authenticated user could grant themselves unlimited free VIP. That
  // self-service endpoint is removed outright. The only paths that can now
  // mark a user VIP are the payment-verified flow in
  // `SubscriptionsService.activateFromPayment` (via `/payments/*`) and these
  // explicit admin actions, which are audited.
  // ---------------------------------------------------------------------------

  @Post(':id/grant-vip')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] Grant VIP for N days, audited' })
  @ApiOkResponse({ type: Subscription })
  async grantVip(
    @CurrentUser() admin: User,
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() dto: GrantVipDto,
  ) {
    const days = Number(dto.customDays || dto.duration);
    return this.subscriptionsService.adminGrantDuration(
      admin.id,
      userId,
      days,
      SubscriptionAuditAction.ADMIN_GRANT,
    );
  }

  @Post(':id/extend-vip')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] Extend an existing VIP period, audited' })
  @ApiOkResponse({ type: Subscription })
  async extendVip(
    @CurrentUser() admin: User,
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() dto: GrantVipDto,
  ) {
    const days = Number(dto.customDays || dto.duration);
    return this.subscriptionsService.adminGrantDuration(
      admin.id,
      userId,
      days,
      SubscriptionAuditAction.ADMIN_EXTEND,
    );
  }

  @Delete(':id/revoke-vip')
  @Roles('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] Revoke VIP immediately, audited' })
  @ApiNoContentResponse()
  async revokeVip(
    @CurrentUser() admin: User,
    @Param('id', ParseUUIDPipe) userId: string,
  ) {
    await this.subscriptionsService.adminRevoke(admin.id, userId);
  }

  @Get('vip/stats')
  @Roles('admin')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] VIP counts' })
  @ApiOkResponse({ type: VipStatsDto })
  async getVipStats() {
    return this.subscriptionsService.getVipStats();
  }

  @Post('vip/check-expired')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] Manually trigger the expiry sweep' })
  @ApiOkResponse({ type: CheckExpiredResponseDto })
  async checkExpiredVips() {
    const result = await this.subscriptionExpiryService.manualExpiryCheck();
    return { message: 'Expired VIPs checked and updated', ...result };
  }

  // ---------------------------------------------------------------------------
  // Roles
  // ---------------------------------------------------------------------------

  @Patch(':id/roles')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: "[admin] Replace a user's roles" })
  @ApiOkResponse({ type: AdminUserDto })
  async updateUserRoles(
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() updateUserRolesDto: UpdateUserRolesDto,
  ) {
    return this.usersService.updateUserRoles(userId, updateUserRolesDto);
  }

  @Post(':id/roles/:roleName')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] Add a single role' })
  @ApiOkResponse({ type: AdminUserDto })
  async addRoleToUser(
    @Param('id', ParseUUIDPipe) userId: string,
    @Param('roleName') roleName: string,
  ) {
    return this.usersService.addRoleToUser(userId, roleName);
  }

  @Delete(':id/roles/:roleName')
  @Roles('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] Remove a single role' })
  @ApiNoContentResponse()
  async removeRoleFromUser(
    @Param('id', ParseUUIDPipe) userId: string,
    @Param('roleName') roleName: string,
  ) {
    await this.usersService.removeRoleFromUser(userId, roleName);
  }

  // Declared last so the literal routes above (me, search, vip/stats) win.
  @Get(':id')
  @Roles('admin')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary:
      '[admin] One user with roles and live subscription summary (incl. plan name)',
  })
  @ApiOkResponse({ type: AdminUserDto })
  async getUser(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.getAdminUser(id);
  }
}
