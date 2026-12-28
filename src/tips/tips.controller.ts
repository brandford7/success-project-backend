import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { TipsService } from './tips.service';
import { CreateTipDto } from './dto/create-tip.dto';
import { UpdateTipDto } from './dto/update-tip.dto';
import { QueryTipsDto } from './dto/query-tips.dto';
import { QueryRecordDto } from './dto/query-record.dto';
import { QueryTeasersDto } from './dto/query-teasers.dto';

import { User } from '../users/entities/user.entity';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';

import { VipGuard } from '../common/guards/vip.guard';
import { Public } from '../common/decorators/public.decorator';
import { UpdateTipStatusDto } from './dto/update-tip-status.dto';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import {
  PaginatedTipsDto,
  TipFacetsDto,
  TipRecordDto,
  TipStatisticsDto,
  Tip,
} from '../common/dto/response-schemas.dto';

@ApiTags('tips')
@Controller('tips')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TipsController {
  constructor(private readonly tipsService: TipsService) {}

  @Post()
  @Roles('admin')
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: Tip })
  async create(@CurrentUser() user: User, @Body() createTipDto: CreateTipDto) {
    return this.tipsService.create(createTipDto, user);
  }

  @Get()
  @Public()
  @ApiOkResponse({ type: PaginatedTipsDto })
  async findAll(@Query() query: QueryTipsDto, @CurrentUser() user?: User) {
    return this.tipsService.findAll(query, user);
  }

  @Get('vip')
  @UseGuards(VipGuard)
  @ApiOkResponse({ type: PaginatedTipsDto })
  async getVipTips(@CurrentUser() user: User, @Query() query: QueryTipsDto) {
    return this.tipsService.getVipTips(user, query);
  }

  @Get('facets')
  @Public()
  @ApiOperation({
    summary:
      'Filter-UI counts: leagues with tip counts and per-day counts (today-7..today+7, UTC). Counts only; non-VIP callers count free tips only.',
  })
  @ApiOkResponse({ type: TipFacetsDto })
  async facets(@Query() query: QueryTipsDto, @CurrentUser() user?: User) {
    return this.tipsService.getFacets(query, user);
  }

  @Get('record')
  @Public()
  @ApiOperation({
    summary:
      'Track record in one call: settled counts + most recent settled tips (free by default; access=all for VIP/admin)',
  })
  @ApiOkResponse({ type: TipRecordDto })
  async record(@Query() q: QueryRecordDto, @CurrentUser() user?: User) {
    return this.tipsService.getRecord(q.access, q.limit, user);
  }

  @Get('teasers')
  @Public()
  @ApiOperation({
    summary:
      'Locked VIP teasers for public pages: published, pending VIP tips in a UTC day range (default today). Match, league, kickoff and status only, never the pick, market or odds.',
  })
  async teasers(@Query() q: QueryTeasersDto) {
    return this.tipsService.getTeasers(q);
  }

  @Get('statistics')
  @Public()
  @ApiOkResponse({ type: TipStatisticsDto })
  async getStatistics() {
    return this.tipsService.getStatistics();
  }

  @Get(':id')
  @Public()
  @ApiOkResponse({ type: Tip })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user?: User,
  ) {
    // Premium tips are only returned to entitled callers (checked in service).
    return this.tipsService.findById(id, user);
  }

  @Patch(':id')
  @Roles('admin')
  @ApiOkResponse({ type: Tip })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateTipDto: UpdateTipDto,
    @CurrentUser() user: User,
  ) {
    return this.tipsService.update(id, updateTipDto, user);
  }

  @Patch(':id/status')
  @Roles('admin') // only admins can result a tip
  @ApiOkResponse({ type: Tip })
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateDto: UpdateTipStatusDto,
  ) {
    return this.tipsService.updateStatus(id, updateDto);
  }

  @Delete(':id')
  @Roles('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
  ) {
    await this.tipsService.delete(id, user);
  }
}
