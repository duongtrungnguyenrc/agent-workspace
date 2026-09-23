import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import type { AuthenticatedRequest } from '../types/authenticated-request.type';
import type { AccessTokenClaims } from '../types/access-token-claims.type';

/**
 * Proves who is calling, for every HTTP route that has not explicitly opted out.
 *
 * It is registered globally rather than per-controller on purpose: a new controller is protected by default, and
 * exposing one takes a visible `@Public()` that shows up in review.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');

    if (scheme !== 'Bearer' || !token) {
      throw new UnauthorizedException('A bearer access token is required');
    }

    let claims: AccessTokenClaims;

    try {
      claims = await this.jwtService.verifyAsync<AccessTokenClaims>(token);
    } catch {
      // Expiry and tampering are the same answer to the caller. Saying which would help someone guessing.
      throw new UnauthorizedException('The access token is not valid');
    }

    request.user = {
      userId: claims.sub,
      email: claims.email,
      sessionId: claims.sid,
    };

    return true;
  }
}
