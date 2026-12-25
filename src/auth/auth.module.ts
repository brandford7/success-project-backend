import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { UsersModule } from '../users/users.module';
import { User } from '../users/entities/user.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { UserToken } from './entities/user-token.entity';
import { EmailModule } from '../email/email.module';
import { KeyedRateLimiter } from '../common/keyed-rate-limiter';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, RefreshToken, UserToken]),
    PassportModule.register({ defaultStrategy: 'jwt' }),
    // Secret/TTL are supplied per-call by TokenService (see token.service.ts)
    // so access and refresh paths can never accidentally share options; the
    // module registration only needs to exist for JwtService to be
    // injectable.
    JwtModule.register({}),
    UsersModule,
    EmailModule,
  ],
  controllers: [AuthController],
  providers: [AuthService, TokenService, JwtStrategy, KeyedRateLimiter],
  exports: [AuthService, TokenService, JwtStrategy, PassportModule],
})
export class AuthModule {}
