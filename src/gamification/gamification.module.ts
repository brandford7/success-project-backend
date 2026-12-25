import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Prediction } from './entities/prediction.entity';
import { PointsLedgerEntry } from './entities/points-ledger-entry.entity';
import { UserGameProfile } from './entities/user-game-profile.entity';
import { Badge } from './entities/badge.entity';
import { UserBadge } from './entities/user-badge.entity';
import { LeaderboardEntry } from './entities/leaderboard-entry.entity';
import { Tip } from '../tips/entities/tip.entity';
import { GamificationService } from './gamification.service';
import { LeaderboardService } from './leaderboard.service';
import { GamificationController } from './gamification.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { BadgesSeedService } from './badges-seed.service';

@Module({
  imports: [
    NotificationsModule,
    TypeOrmModule.forFeature([
      Prediction,
      PointsLedgerEntry,
      UserGameProfile,
      Badge,
      UserBadge,
      LeaderboardEntry,
      Tip,
    ]),
  ],
  controllers: [GamificationController],
  providers: [GamificationService, LeaderboardService, BadgesSeedService],
  exports: [GamificationService],
})
export class GamificationModule {}
