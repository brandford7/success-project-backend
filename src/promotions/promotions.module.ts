import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmailModule } from '../email/email.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { Tip } from '../tips/entities/tip.entity';
import { User } from '../users/entities/user.entity';
import { Partner } from './entities/partner.entity';
import { PromoClick } from './entities/promo-click.entity';
import { PromoDailyStat } from './entities/promo-daily-stat.entity';
import { PromoSettings } from './entities/promo-settings.entity';
import { BookingCode } from './entities/booking-code.entity';
import { RewardClaim } from './entities/reward-claim.entity';
import { PromotionsService } from './promotions.service';
import { BookingCodesService } from './booking-codes.service';
import { RewardClaimsService } from './reward-claims.service';
import { GoController, PromotionsController } from './promotions.controller';
import { AdminPromotionsController } from './admin-promotions.controller';
import {
  AdminBookingCodesController,
  AdminRewardClaimsController,
  BookingCodesController,
  RewardClaimsController,
} from './booking.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Partner,
      PromoClick,
      PromoDailyStat,
      PromoSettings,
      BookingCode,
      RewardClaim,
      Tip,
      User,
    ]),
    EmailModule,
    SubscriptionsModule,
  ],
  // The booking / reward controllers are registered before the partner admin
  // controller so their literal paths are matched first.
  controllers: [
    BookingCodesController,
    RewardClaimsController,
    AdminBookingCodesController,
    AdminRewardClaimsController,
    PromotionsController,
    GoController,
    AdminPromotionsController,
  ],
  providers: [PromotionsService, BookingCodesService, RewardClaimsService],
})
export class PromotionsModule {}
