import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Partner } from './entities/partner.entity';
import { PromoClick } from './entities/promo-click.entity';
import { PromoDailyStat } from './entities/promo-daily-stat.entity';
import { PromoSettings } from './entities/promo-settings.entity';
import { PromotionsService } from './promotions.service';
import { GoController, PromotionsController } from './promotions.controller';
import { AdminPromotionsController } from './admin-promotions.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Partner,
      PromoClick,
      PromoDailyStat,
      PromoSettings,
    ]),
  ],
  controllers: [PromotionsController, GoController, AdminPromotionsController],
  providers: [PromotionsService],
})
export class PromotionsModule {}
