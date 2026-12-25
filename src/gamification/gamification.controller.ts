import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { GamificationService } from './gamification.service';
import { LeaderboardService } from './leaderboard.service';
import { SubmitPredictionDto } from './dto/submit-prediction.dto';
import { QueryPredictionsDto } from './dto/query-predictions.dto';
import { QueryLeaderboardDto } from './dto/query-leaderboard.dto';
import { LeaderboardPeriod } from './entities/leaderboard-entry.entity';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { User } from '../users/entities/user.entity';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  MyStatsDto,
  UnlockedBadgeDto,
  StreaksDto,
  CheckInResponseDto,
  PaginatedPredictionsDto,
  LeaderboardResponseDto,
  Prediction,
  Badge,
} from '../common/dto/response-schemas.dto';

@ApiTags('gamification')
@ApiBearerAuth('access-token')
@Controller('gamification')
export class GamificationController {
  constructor(
    private readonly gamification: GamificationService,
    private readonly leaderboard: LeaderboardService,
  ) {}

  @Get('me/stats')
  @ApiOperation({ summary: 'My points, level, accuracy, streaks and rank' })
  @ApiOkResponse({ type: MyStatsDto })
  stats(@CurrentUser() user: User) {
    return this.gamification.getMyStats(user.id);
  }

  @Get('me/badges')
  @ApiOperation({ summary: 'Badges I have unlocked' })
  @ApiOkResponse({ type: UnlockedBadgeDto, isArray: true })
  myBadges(@CurrentUser() user: User) {
    return this.gamification.getMyBadges(user.id);
  }

  @Get('me/streaks')
  @ApiOperation({ summary: 'Login and winning streak status' })
  @ApiOkResponse({ type: StreaksDto })
  streaks(@CurrentUser() user: User) {
    return this.gamification.getStreaks(user.id);
  }

  @Post('me/check-in')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Daily check-in (idempotent per UTC day)' })
  @ApiOkResponse({ type: CheckInResponseDto })
  checkIn(@CurrentUser() user: User) {
    return this.gamification.checkIn(user.id);
  }

  @Post('predictions')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Submit a prediction (final; closed at kickoff)',
  })
  @ApiCreatedResponse({ type: Prediction })
  submit(@CurrentUser() user: User, @Body() dto: SubmitPredictionDto) {
    return this.gamification.submitPrediction(user, dto);
  }

  @Get('predictions')
  @ApiOperation({ summary: 'My predictions, paginated' })
  @ApiOkResponse({ type: PaginatedPredictionsDto })
  list(@CurrentUser() user: User, @Query() q: QueryPredictionsDto) {
    return this.gamification.listMyPredictions(user.id, q);
  }

  @Get('badges')
  @Public()
  @ApiOperation({ summary: 'Achievements catalogue' })
  @ApiOkResponse({ type: Badge, isArray: true })
  catalogue() {
    return this.gamification.getCatalogue();
  }

  @Get('leaderboard')
  @Public()
  @ApiOperation({
    summary:
      'Leaderboard (all_time | monthly | weekly), with my rank if signed in',
  })
  @ApiOkResponse({ type: LeaderboardResponseDto })
  async board(@Query() q: QueryLeaderboardDto, @CurrentUser() user?: User) {
    const period = q.period ?? LeaderboardPeriod.ALL_TIME;
    const page = await this.leaderboard.getPage(
      period,
      q.page ?? 1,
      q.limit ?? 20,
    );
    const me = user ? await this.leaderboard.getMyRank(user.id, period) : null;
    return { ...page, me };
  }
}
