import {
  Injectable,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

/**
 * Registered GLOBALLY (APP_GUARD in AppModule): every route requires a valid
 * access token unless it is marked `@Public()`.
 *
 * On a public route the token is still *attempted*, so handlers can
 * personalise the response for signed-in callers (e.g. the tips feed unlocks
 * premium tips for VIPs) — but a missing/invalid/expired token never blocks a
 * public route, it just yields `request.user === undefined`.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  private isPublic(context: ExecutionContext): boolean {
    return !!this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    try {
      return (await super.canActivate(context)) as boolean;
    } catch (error) {
      if (this.isPublic(context)) return true;
      throw error;
    }
  }

  handleRequest<TUser = unknown>(
    err: unknown,
    user: TUser | false | null | undefined,
    info: unknown,
    context: ExecutionContext,
  ): TUser {
    if (!user && this.isPublic(context)) {
      // Public route, no (valid) credentials: continue anonymously.
      return null as TUser;
    }

    if (err || !user) {
      const name = (info as { name?: string } | undefined)?.name;
      if (name === 'TokenExpiredError') {
        throw new UnauthorizedException('Token has expired');
      }
      throw err instanceof Error
        ? err
        : new UnauthorizedException('Authentication failed');
    }

    return user;
  }
}
