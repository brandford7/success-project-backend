import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { UsersService } from '../../users/users.service';
import { User } from '../../users/entities/user.entity';
import { AppConfigService } from '../../config/app-config.service';
import { AccessTokenPayload } from '../token.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly config: AppConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      // Bearer header only. The previous implementation also accepted the
      // token from a `?token=` query string and a `jwt` cookie — both weaker
      // transports (query strings land in proxy/access logs and browser
      // history; this API does not otherwise use cookie auth, so accepting
      // one widened CSRF exposure for no benefit).
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.jwtSecret,
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
    });
  }

  async validate(payload: AccessTokenPayload): Promise<User> {
    if (!payload.sub) {
      throw new UnauthorizedException('Invalid token payload');
    }

    const user = await this.usersService.findAuthUser(payload.sub);

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Token-version check: a password change, reset, or admin lockout bumps
    // `tokenVersion`. Any access token signed before that bump — no matter
    // how far from its own expiry — stops authenticating immediately rather
    // than waiting out its TTL.
    if ((payload.tv ?? 0) !== (user.tokenVersion ?? 0)) {
      throw new UnauthorizedException(
        'Token is no longer valid — please sign in again',
      );
    }

    // NOTE: no `isLocked()` check here on purpose. The failed-login lockout
    // protects the *login* endpoint against password guessing; applying it to
    // already-authenticated sessions would let an attacker who merely guesses
    // wrong passwords for a victim's email sign the victim out. (It also
    // could not work: `lockedUntil` is `select:false` and not loaded here.)
    // Hard cut-off of a session is `tokenVersion` (checked above).

    // Which session (refresh-token family) this token belongs to, so
    // GET /auth/sessions can mark "this device". Never a token itself.
    if (typeof payload.sid === 'string') user.sessionId = payload.sid;

    return user;
  }
}
