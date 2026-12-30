import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppThrottlerGuard } from './common/guards/app-throttler.guard';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'crypto';

import { AppConfigModule } from './config/app-config.module';
import { AppConfigService } from './config/app-config.service';
import { AppCacheModule } from './cache/app-cache.module';
import { buildTypeOrmOptions } from './database/typeorm-options';

import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { RolesModule } from './role/role.module';
import { TipsModule } from './tips/tips.module';
import { AdminTipsModule } from './admin-tips/admin-tips.module';
import { PaymentsModule } from './payments/payments.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { GamificationModule } from './gamification/gamification.module';
import { EmailModule } from './email/email.module';
import { NotificationsModule } from './notifications/notifications.module';
import { LeagueModule } from './league/league.module';
import { PickModule } from './pick/pick.module';
import { HealthModule } from './health/health.module';
import { PromotionsModule } from './promotions/promotions.module';
import { TipstersModule } from './tipsters/tipsters.module';

import { THROTTLERS } from './common/throttler.config';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { RolesGuard } from './common/guards/roles.guard';

@Module({
  imports: [
    // Validated configuration — boot aborts on missing/invalid env. Global,
    // so every module below gets AppConfigService without re-importing it.
    AppConfigModule,

    LoggerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.logLevel,
          // Pretty-print locally; structured JSON (the default) in
          // production, which is what log aggregators expect.
          transport: config.isDevelopment
            ? { target: 'pino-pretty', options: { singleLine: true } }
            : undefined,
          // Correlation id: honour an inbound X-Request-Id (from a gateway /
          // load balancer), otherwise mint one, and echo it back so a client
          // can quote it in a bug report.
          genReqId: (
            req: { headers: Record<string, unknown> },
            res: { setHeader: (k: string, v: string) => void },
          ) => {
            const inbound = req.headers['x-request-id'];
            const id =
              typeof inbound === 'string' && /^[\w-]{8,64}$/.test(inbound)
                ? inbound
                : randomUUID();
            res.setHeader('X-Request-Id', id);
            return id;
          },
          redact: {
            // Never let a password, token, or Authorization header reach the
            // log output, however a request/response happens to carry one.
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.body.password',
              'req.body.currentPassword',
              'req.body.newPassword',
              'req.body.token',
              'req.body.refreshToken',
              'req.body.accessToken',
              'res.headers["set-cookie"]',
            ],
            censor: '[redacted]',
          },
        },
      }),
    }),

    ScheduleModule.forRoot(),
    AppCacheModule,

    ThrottlerModule.forRoot(THROTTLERS),

    TypeOrmModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        ...buildTypeOrmOptions(config, {
          // No entity glob at runtime: entities are registered by CLASS via
          // each module's TypeOrmModule.forFeature (autoLoadEntities). A
          // filesystem glob loads its own copy of each entity file, and on
          // Windows a drive-letter case mismatch made that a *different*
          // class from the one the repositories use ("No metadata for Plan").
          // The standalone CLI data-source (database/data-source.ts) still
          // uses a glob; it has no Nest module graph.
          entities: [],
          migrations: [__dirname + '/database/migrations/*{.ts,.js}'],
        }),
        autoLoadEntities: true,
      }),
    }),

    RolesModule, // Must be before AuthModule
    UsersModule,
    AuthModule,
    TipsModule,
    AdminTipsModule,
    SubscriptionsModule,
    PaymentsModule,
    GamificationModule,
    NotificationsModule,
    EmailModule,
    LeagueModule,
    PickModule,
    HealthModule,
    PromotionsModule,
    TipstersModule,
  ],

  providers: [
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_GUARD,
      useClass: AppThrottlerGuard,
    },
    // Global auth: every route requires a valid access token unless marked
    // `@Public()`. Previously enforced per-controller via `@UseGuards`,
    // which meant a controller that forgot the decorator was open by
    // default; this makes "public" the thing you have to opt into instead.
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    // Global so `@Roles(...)` can never be silently ignored on a controller
    // that forgot `@UseGuards(RolesGuard)`.
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
  ],
})
export class AppModule {}
