import {
  ArgumentsHost,
  Body,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import { Throttle, ThrottlerException } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { clientCountry, rateLimitIp } from '../common/client-ip';
import { AppConfigService } from '../config/app-config.service';
import { hasVipAccess } from '../subscriptions/entitlement';
import { User } from '../users/entities/user.entity';
import { PromotionsService } from './promotions.service';
import { PromotionsQueryDto, RecordViewsDto } from './promotions.dto';
import {
  PROMO_GO_THROTTLE,
  PROMO_VIEWS_THROTTLE,
} from './promotions.constants';

/** Public partner promotions: placement lists, logos and view counting. */
@ApiTags('promotions')
@Controller('promotions')
export class PromotionsController {
  constructor(
    private readonly svc: PromotionsService,
    private readonly config: AppConfigService,
  ) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Partners for one placement (country, date and VIP rules applied). Empty list = render nothing.',
  })
  list(
    @Query() q: PromotionsQueryDto,
    @Req() req: Request,
    @CurrentUser() user?: User | null,
  ) {
    return this.svc.listForPlacement(q.placement, {
      country: clientCountry(
        req,
        this.config.ssrProxySecret,
        this.config.trustCfIpCountry,
      ),
      vip: !!user && hasVipAccess(user),
      tipId: q.tipId ?? null,
    });
  }

  @Get('logo/:id/:hash')
  @Public()
  @ApiOperation({ summary: 'Partner logo bytes (immutable URL)' })
  async logo(
    @Param('id') id: string,
    @Param('hash') hash: string,
    @Res() res: Response,
  ): Promise<void> {
    const logo = await this.svc.getLogo(id, hash);
    if (!logo) throw new NotFoundException('Logo not found');
    res.setHeader('Content-Type', logo.mime);
    res.setHeader('Content-Length', String(logo.bytes.length));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    // helmet defaults CORP to same-origin, which would block the <img> on the
    // site's own (different) origin.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.status(200).end(logo.bytes);
  }

  @Post('views')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle(PROMO_VIEWS_THROTTLE)
  @ApiOperation({ summary: 'Count promo impressions (batched, max 20)' })
  async views(@Body() dto: RecordViewsDto): Promise<void> {
    await this.svc.recordViews(dto.items);
  }
}

function bookmakersUrl(config: AppConfigService): string {
  return `${config.frontendUrl.replace(/\/+$/, '')}/bookmakers`;
}

/** Headers for every /go answer: never cached, never indexed, no cookies. */
function goHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.removeHeader('Set-Cookie');
}

/**
 * A throttled /go is still a real visitor's click (or a bot): send them to the
 * bookmakers page instead of showing a JSON 429. No click is counted.
 */
@Catch(ThrottlerException)
export class GoThrottleRedirectFilter implements ExceptionFilter {
  constructor(private readonly config: AppConfigService) {}

  catch(_exception: ThrottlerException, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    goHeaders(res);
    res.redirect(302, bookmakersUrl(this.config));
  }
}

/**
 * GET /go/:slug: affiliate redirect. The Location is ALWAYS the partner's
 * stored URL (never anything from the request), so this is not an open
 * redirect. Unknown, inactive, out-of-date or not-licensed-here partners
 * (and throttled requests) go to the site's bookmakers page.
 *
 * Called by the browser OR by the Nuxt server (with X-SSR-Auth, the visitor's
 * IP and country): the answer is a plain 302 with an absolute Location and no
 * cookies, which the Nuxt route passes on unchanged.
 */
@ApiTags('promotions')
@Controller('go')
@UseFilters(GoThrottleRedirectFilter)
export class GoController {
  constructor(
    private readonly svc: PromotionsService,
    private readonly config: AppConfigService,
  ) {}

  @Get(':slug')
  @Public()
  @Throttle(PROMO_GO_THROTTLE)
  @ApiOperation({ summary: 'Record a partner click and 302 to its stored URL' })
  async go(
    @Param('slug') slug: string,
    @Query('p') p: unknown,
    @Query('t') t: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const secret = this.config.ssrProxySecret;
    const target = await this.svc.resolveClick(slug, {
      placement: p,
      tipId: t,
      ip: rateLimitIp(req, secret),
      country: clientCountry(req, secret, this.config.trustCfIpCountry),
    });
    goHeaders(res);
    res.redirect(302, target ?? bookmakersUrl(this.config));
  }
}
