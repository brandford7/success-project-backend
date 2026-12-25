import { Controller, Get, Post, Body, Query, Patch } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { MessageResponseDto } from '../auth/dto/auth-response.dto';
import { PickUsageResponseDto } from '../common/dto/response-schemas.dto';
import { PicksService } from './pick.service';
import { Pick } from './entities/pick.entity';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { IncrementPickUsageDto } from './dto/increment-usage.dto';
import { QueryPopularPicksDto } from './dto/query-popular-picks.dto';
import { ApiOkResponse } from '@nestjs/swagger';

@ApiTags('tips')
@Controller('picks')
export class PicksController {
  constructor(private readonly picksService: PicksService) {}

  @Get()
  @Public()
  @ApiOkResponse({ type: Pick, isArray: true })
  async getAllPicks(): Promise<Pick[]> {
    return this.picksService.findAll();
  }

  @Get('popular')
  @Public()
  @ApiOkResponse({ type: Pick, isArray: true })
  async getPopular(@Query() q: QueryPopularPicksDto): Promise<Pick[]> {
    return this.picksService.getPopularPicks(q.limit ?? 15);
  }

  // SECURITY: `seed` and `usage` were previously completely unauthenticated
  // writes (anyone could inflate usage counters or trigger the seeder).
  @Post('seed')
  @Roles('admin')
  @ApiOkResponse({ type: MessageResponseDto })
  async seedPicks(): Promise<{ message: string }> {
    await this.picksService.seedCommonPicks();
    return { message: 'Common picks seeded successfully' };
  }

  @Patch('usage')
  @Roles('admin')
  @ApiOkResponse({ type: PickUsageResponseDto })
  async incrementUsage(
    @Body() body: IncrementPickUsageDto,
  ): Promise<{ success: boolean }> {
    await this.picksService.incrementUsage(body.name, body.category);
    return { success: true };
  }
}
