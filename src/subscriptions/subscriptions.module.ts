import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Plan } from './entities/plan.entity';
import { Subscription } from './entities/subscription.entity';
import { Transaction } from './entities/transaction.entity';
import { SubscriptionAuditLog } from './entities/subscription-audit-log.entity';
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
    ]),
    EmailModule,
    NotificationsModule,
  ],
  controllers: [SubscriptionsController],
  providers: [
    SubscriptionsService,
    PlansSeedService,
    SubscriptionExpiryService,
  ],
  exports: [SubscriptionsService, SubscriptionExpiryService],
})
export class SubscriptionsModule {}
