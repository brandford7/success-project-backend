import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Plan } from './entities/plan.entity';
import { Subscription } from './entities/subscription.entity';
import { Transaction } from './entities/transaction.entity';
import { SubscriptionAuditLog } from './entities/subscription-audit-log.entity';
import { PlanPrice } from './entities/plan-price.entity';
import { CurrencyGateway } from './entities/currency-gateway.entity';
import { PricingService } from './pricing.service';
import { AdminPricingController } from './admin-pricing.controller';
import { SubscriptionsService } from './subscriptions.service';
import { SubscriptionsController } from './subscriptions.controller';
import { PlansSeedService } from './plans-seed.service';
import { SubscriptionExpiryService } from './subscription-expiry.service';
import { EmailModule } from '../email/email.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Plan,
      Subscription,
      Transaction,
      SubscriptionAuditLog,
      PlanPrice,
      CurrencyGateway,
    ]),
    EmailModule,
    NotificationsModule,
  ],
  controllers: [SubscriptionsController, AdminPricingController],
  providers: [
    SubscriptionsService,
    PlansSeedService,
    SubscriptionExpiryService,
    PricingService,
  ],
  exports: [SubscriptionsService, SubscriptionExpiryService, PricingService],
})
export class SubscriptionsModule {}
