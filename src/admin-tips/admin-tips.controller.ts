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
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { AdminTipsService } from './admin-tips.service';
import {
  AutocompleteQueryDto,
  AutocompleteResponseDto,
  BulkCreateResponseDto,
  BulkCreateTipsDto,
  DraftTipFieldsDto,
  ParseTipsDto,
  ParseTipsResponseDto,
  ScheduleTipDto,
  SettleBulkDto,
  SettleBulkResponseDto,
} from './admin-tips.dto';

/**
 * Fast tip posting for admins (global JwtAuthGuard + RolesGuard: every route
 * here requires the admin role). All data comes from our own database.
 */
@ApiTags('admin')
@ApiBearerAuth('access-token')
@Roles('admin')
@Controller('admin')
export class AdminTipsController {
  constructor(private readonly svc: AdminTipsService) {}

  @Post('tips/parse')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      '[admin] Parse free-text lines into draft tips (one per line, max 50). Never saves.',
  })
  @ApiOkResponse({ type: ParseTipsResponseDto })
  parse(@Body() dto: ParseTipsDto) {
    return this.svc.parse(dto.text, {
      defaultLeague: dto.defaultLeague,
      defaultIsVip: dto.defaultIsVip,
      acceptNewNames: dto.acceptNewNames,
    });
  }

  @Post('tips/bulk')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      '[admin] Create up to 50 tips in one transaction (all-or-nothing unless partial=true); idempotent by key',
  })
  @ApiOkResponse({ type: BulkCreateResponseDto })
  bulk(@CurrentUser() admin: User, @Body() dto: BulkCreateTipsDto) {
    return this.svc.bulkCreate(
      admin,
      dto.idempotencyKey,
      dto.tips,
      !!dto.partial,
    );
  }

  @Get('autocomplete')
  @Throttle({ default: { limit: 240, ttl: 60_000 } })
  @ApiOperation({
    summary: '[admin] Ranked suggestions from our own tips/leagues/picks',
  })
  @ApiOkResponse({ type: AutocompleteResponseDto })
  autocomplete(@Query() q: AutocompleteQueryDto) {
    return this.svc.autocomplete(q.type, q.q, q.limit ?? 10);
  }

  @Post('tips/:id/duplicate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[admin] Draft copy of a tip (kickoff cleared); nothing is saved',
  })
  @ApiOkResponse({ type: DraftTipFieldsDto })
  duplicate(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.duplicate(id);
  }

  @Patch('tips/:id/schedule')
  @ApiOperation({
    summary:
      '[admin] Schedule (future publishAt) or publish now / cancel schedule (publishAt: null)',
  })
  schedule(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ScheduleTipDto,
  ) {
    return this.svc.schedule(id, dto.publishAt);
  }

  @Post('tips/settle-bulk')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      '[admin] Settle many tips (each row atomic + idempotent); dryRun=true returns suggested statuses only',
  })
  @ApiOkResponse({ type: SettleBulkResponseDto })
  settleBulk(@Body() dto: SettleBulkDto) {
    return this.svc.settleBulk(dto.rows, !!dto.dryRun);
  }
}
