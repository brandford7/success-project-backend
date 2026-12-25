import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tip } from '../tips/entities/tip.entity';
import { TipsModule } from '../tips/tips.module';
import { GamificationModule } from '../gamification/gamification.module';
import { AdminBulkRequest } from './admin-bulk-request.entity';
import { AdminTipsController } from './admin-tips.controller';
import { AdminTipsService } from './admin-tips.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Tip, AdminBulkRequest]),
    TipsModule,
    GamificationModule,
  ],
  controllers: [AdminTipsController],
  providers: [AdminTipsService],
})
export class AdminTipsModule {}
