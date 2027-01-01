import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import * as webpush from 'web-push';
import { PushSubscription } from './entities/push-subscription.entity';
import { NotificationPreferences } from './entities/notification-preferences.entity';
import { NotificationLog } from './entities/notification-log.entity';
import { NotificationsService } from './notifications.service';
import { NotificationTriggersService } from './notification-triggers.service';
import { NotificationTipAlertsService } from './notification-tip-alerts.service';
import { NotificationsController } from './notifications.controller';
import { PushSenderService, WEB_PUSH_CLIENT } from './push-sender.service';
import { PushCryptoService } from './push-crypto.service';

/**
 * Web push. Imports nothing from gamification/subscriptions: those modules
 * import THIS one and call NotificationsService after their own work commits,
 * so there is no dependency cycle.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PushSubscription,
      NotificationPreferences,
      NotificationLog,
    ]),
  ],
  controllers: [NotificationsController],
  providers: [
    { provide: WEB_PUSH_CLIENT, useValue: webpush },
    PushSenderService,
    PushCryptoService,
    NotificationsService,
    NotificationTriggersService,
    NotificationTipAlertsService,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
