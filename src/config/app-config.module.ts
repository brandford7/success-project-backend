import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppConfigService } from './app-config.service';
import { validateEnvironment } from './env.validation';

/**
 * Wraps `@nestjs/config` with boot-time schema validation and exposes the
 * typed {@link AppConfigService}. Global so no feature module has to remember
 * to import it (and so nothing is tempted to read `process.env` directly).
 */
@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
      cache: true,
      // Boot aborts here if anything required is missing or inconsistent.
      validate: validateEnvironment,
    }),
  ],
  providers: [AppConfigService],
  exports: [AppConfigService, ConfigModule],
})
export class AppConfigModule {}
