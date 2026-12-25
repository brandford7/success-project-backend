import { Controller, Get, Query } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import { LeaguesService } from './league.service';
import { Public } from '../common/decorators/public.decorator';
import {
  CountryLeaguesDto,
  PopularLeaguesDto,
  SearchLeaguesDto,
} from './dto/query-leagues.dto';
import { ApiOkResponse } from '@nestjs/swagger';
import { League } from './entities/league.entity';

@ApiTags('tips')
@Controller('leagues')
@SkipThrottle()
export class LeaguesController {
  constructor(private readonly leaguesService: LeaguesService) {}

  @Get()
  @Public()
  @ApiOkResponse({ type: League, isArray: true })
  async findAll() {
    return this.leaguesService.findAll();
  }

  @Get('search')
  @Public()
  @ApiOkResponse({ type: League, isArray: true })
  async search(@Query() dto: SearchLeaguesDto) {
    if (!dto.q || dto.q.length < 2) return [];
    return this.leaguesService.searchLeagues(dto.q);
  }

  @Get('popular')
  @Public()
  @ApiOkResponse({ type: League, isArray: true })
  async popular(@Query() dto: PopularLeaguesDto) {
    return this.leaguesService.getPopularLeagues(dto.limit ?? 10);
  }

  @Get('by-country')
  @Public()
  @ApiOkResponse({ type: League, isArray: true })
  async byCountry(@Query() dto: CountryLeaguesDto) {
    return this.leaguesService.findByCountry(dto.country);
  }
}
