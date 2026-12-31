import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
  Header,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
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
import { PricingService } from './pricing.service';
import { AppConfigService } from '../config/app-config.service';
import { clientCountry } from '../common/client-ip';

@ApiTags('subscriptions')
@Controller('subscriptions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SubscriptionsController {
  constructor(
    private readonly subscriptionsService: SubscriptionsService,
    private readonly pricing: PricingService,
    private readonly config: AppConfigService,
  ) {}

  private country(req: Request): string | null {
    return clientCountry(
      req,
      this.config.ssrProxySecret,
      this.config.trustCfIpCountry,
    );
  }

  /**
   * Public catalogue: active plans priced in one currency, the requested one
   * if it can be paid today, else the visitor's country currency, else GHS.
   * `priceMinor`/`currency` are that currency's price; plans without one are
   * left out. Cached inside PricingService (version key bumped by admin
   * edits).
   */
  @Get('plans')
  @Public()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'List active VIP plans in the visitor currency' })
  @ApiQuery({ name: 'currency', required: false, example: 'NGN' })
  @ApiOkResponse({ type: Plan, isArray: true })
  async listPlans(@Req() req: Request, @Query('currency') currency?: string) {
    return (await this.pricing.view(currency, this.country(req))).plans;
  }

  /**
   * The VIP page in one call: the chosen currency, every currency that can be
   * paid today (for the switcher) and the plans in it, each with the
   * gateways that can take it.
   */
  @Get('pricing')
  @Public()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Plans in the visitor currency, the currencies on offer and the gateways per plan',
  })
  @ApiQuery({ name: 'currency', required: false, example: 'NGN' })
  pricingView(@Req() req: Request, @Query('currency') currency?: string) {
    return this.pricing.view(currency, this.country(req));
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
