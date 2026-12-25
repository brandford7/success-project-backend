import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SubscriptionsService } from './subscriptions.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import {
  AdminGrantSubscriptionDto,
  AdminRevokeSubscriptionDto,
} from './dto/admin-grant-subscription.dto';
import { QueryTransactionsDto } from './dto/query-transactions.dto';
import { ApiOkResponse } from '@nestjs/swagger';
import {
  Plan,
  Subscription,
  PaginatedTransactionsDto,
} from '../common/dto/response-schemas.dto';
import { MessageResponseDto } from '../auth/dto/auth-response.dto';
import { SubscriptionAuditLog } from './entities/subscription-audit-log.entity';

const PLANS_CACHE_KEY = 'subscriptions:plans:active';

@ApiTags('subscriptions')
@Controller('subscriptions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SubscriptionsController {
  constructor(
    private readonly subscriptionsService: SubscriptionsService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  /**
   * Public, cacheable catalogue. Plans change rarely (admin action only), so a
   * short TTL cache removes repeated DB hits from what is otherwise the
   * highest-traffic read on the pricing page.
   */
  @Get('plans')
  @Public()
  @ApiOperation({ summary: 'List active VIP plans (cached)' })
  @ApiOkResponse({ type: Plan, isArray: true })
  async listPlans() {
    const cached = await this.cache.get(PLANS_CACHE_KEY);
    if (cached) return cached;

    const plans = await this.subscriptionsService.listActivePlans();
    await this.cache.set(PLANS_CACHE_KEY, plans);
    return plans;
  }

  @Get('me')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'My current subscription (null if none active)' })
  @ApiOkResponse({
    type: Subscription,
    description: 'The live subscription, or null when the user has none',
  })
  async myCurrent(@CurrentUser() user: User) {
    return this.subscriptionsService.getCurrentSubscription(user.id);
  }

  @Get('me/transactions')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'My payment ledger, paginated' })
  @ApiOkResponse({ type: PaginatedTransactionsDto })
  async myTransactions(
    @CurrentUser() user: User,
    @Query() query: QueryTransactionsDto,
  ) {
    return this.subscriptionsService.listMyTransactions(
      user.id,
      query.page ?? 1,
      query.limit ?? 20,
    );
  }

  @Post('me/cancel')
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Turn off auto-renew for my subscription' })
  @ApiOkResponse({ type: Subscription })
  async cancel(@CurrentUser() user: User) {
    return this.subscriptionsService.cancelAutoRenew(user.id);
  }

  @Post('me/reactivate')
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Turn auto-renew back on before period end' })
  @ApiOkResponse({ type: Subscription })
  async reactivate(@CurrentUser() user: User) {
    return this.subscriptionsService.reactivateAutoRenew(user.id);
  }

  // --- admin ------------------------------------------------------------------

  @Post(':userId/grant')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: '[admin] Grant a plan to a user, audited' })
  @ApiOkResponse({ type: Subscription })
  async adminGrant(
    @CurrentUser() admin: User,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AdminGrantSubscriptionDto,
  ) {
    return this.subscriptionsService.adminGrant(
      admin.id,
      userId,
      dto.planId,
      dto.note,
    );
  }

  @Delete(':userId/revoke')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: "[admin] Revoke a user's active subscription, audited",
  })
  @ApiOkResponse({ type: MessageResponseDto })
  async adminRevoke(
    @CurrentUser() admin: User,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AdminRevokeSubscriptionDto,
  ) {
    await this.subscriptionsService.adminRevoke(admin.id, userId, dto.note);
    return { message: 'Subscription revoked' };
  }

  @Get(':userId/audit-trail')
  @Roles('admin')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: "[admin] A user's subscription audit trail" })
  @ApiOkResponse({ type: SubscriptionAuditLog, isArray: true })
  async auditTrail(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.subscriptionsService.getAuditTrail(userId);
  }
}
