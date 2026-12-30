import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tip } from '../tips/entities/tip.entity';
import { TipsModule } from '../tips/tips.module';
import { TipsterProfile } from './entities/tipster-profile.entity';
import { TipstersService } from './tipsters.service';
import { TipstersController } from './tipsters.controller';
import { AdminTipstersController } from './admin-tipsters.controller';

@Module({
  imports: [TypeOrmModule.forFeature([TipsterProfile, Tip]), TipsModule],
  controllers: [TipstersController, AdminTipstersController],
  providers: [TipstersService],
})
export class TipstersModule {}
