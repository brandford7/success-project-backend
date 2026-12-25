import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { UsersModule } from '../users/users.module';
import { CryptoGateway } from './gateways/crypto.gateway';
import { PaystackGateway } from './gateways/paystack.gateway';
import { KoraGateway } from './gateways/kora.gateway';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [
    UsersModule,
    HttpModule.register({ timeout: 10_000, maxRedirects: 2 }),
    SubscriptionsModule,
  ],
  controllers: [PaymentsController],
  providers: [PaymentsService, PaystackGateway, KoraGateway, CryptoGateway],
})
export class PaymentsModule {}
