import { TipsterTipEdit } from './entities/tipster-tip-edit.entity';
import { TipsterProfileEdit } from './entities/tipster-profile-edit.entity';
import { TipsterDailyPost } from './entities/tipster-daily-post.entity';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tip } from '../tips/entities/tip.entity';
import { TipsModule } from '../tips/tips.module';
import { TipsterProfile } from './entities/tipster-profile.entity';
import { TipstersService } from './tipsters.service';
import { TipstersController } from './tipsters.controller';
import { AdminTipstersController } from './admin-tipsters.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      TipsterProfile,
      TipsterTipEdit,
      TipsterProfileEdit,
      TipsterDailyPost,
      Tip,
    ]),
    TipsModule,
  ],
  controllers: [TipstersController, AdminTipstersController],
  providers: [TipstersService],
})
export class TipstersModule {}
