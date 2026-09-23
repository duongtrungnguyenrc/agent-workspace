import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Transactional } from '@nestplatform/transactional';
import bcrypt from 'bcryptjs';
import { AuditService } from '../../audit/services/audit.service';
import { getAuthConfig } from '../../config/utils/config-reader.util';
import { IdentityRepository } from '../repositories/identity.repository';
import type { AuthSession } from '../types/auth-response.type';
import type { AuthUser } from '../types/auth-user.type';

const BCRYPT_ROUNDS = 12;

export type RequestContext = {
  userAgent: string;
  remoteAddress: string;
};

@Injectable()
export class IdentityAuthService {
  constructor(
    private readonly identityRepository: IdentityRepository,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly auditService: AuditService,
  ) {}

  @Transactional()
  async register(
    email: string,
    displayName: string,
    password: string,
    context: RequestContext,
  ): Promise<AuthSession> {
    if (await this.identityRepository.findByEmail(email)) {
      throw new ConflictException('An account already exists for that email address');
    }

    const user = await this.identityRepository.register({
      email,
      displayName,
      passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
    });

    await this.auditService.record({
      organizationId: null,
      actorUserId: user.id,
      action: 'identity.registered',
      subjectType: 'user',
      subjectId: user.id,
    });

    return this.issueSession(user, context);
  }

  async login(
    email: string,
    password: string,
    context: RequestContext,
  ): Promise<AuthSession> {
    const credentialUser = await this.identityRepository.findCredentialUserByEmail(email);

    // Hash against a throwaway value when the account has no password, so a caller cannot tell an unknown
    // address from one that exists but signs in another way by timing the response.
    const passwordHash = credentialUser?.passwordHash ?? '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
    const valid = await bcrypt.compare(password, passwordHash);

    if (!credentialUser || !credentialUser.passwordHash || !valid) {
      await this.auditService.record({
        organizationId: null,
        actorUserId: credentialUser?.id ?? null,
        action: 'identity.login_failed',
        subjectType: 'user',
        subjectId: credentialUser?.id ?? null,
        outcome: 'denied',
        metadata: { remoteAddress: context.remoteAddress },
      });

      throw new UnauthorizedException('Those credentials are not valid');
    }

    await this.identityRepository.markLogin(credentialUser.id);
    await this.auditService.record({
      organizationId: null,
      actorUserId: credentialUser.id,
      action: 'identity.login',
      subjectType: 'user',
      subjectId: credentialUser.id,
      metadata: { remoteAddress: context.remoteAddress },
    });

    return this.issueSession(credentialUser, context);
  }

  /**
   * Exchanges a refresh token for a new pair, rotating the stored hash in the process.
   *
   * Rotation is what makes a stolen refresh token a bounded problem: the thief's first use invalidates the
   * victim's copy, so the next legitimate refresh fails visibly instead of the two sharing the session forever.
   */
  async refresh(refreshToken: string): Promise<AuthSession> {
    const session = await this.identityRepository.findLiveSessionByRefreshToken(refreshToken);

    if (!session) {
      throw new UnauthorizedException('That refresh token is not valid');
    }

    const user = await this.identityRepository.findById(session.userId);

    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('That account can no longer sign in');
    }

    const auth = getAuthConfig(this.configService);
    const rotated = await this.identityRepository.rotateSession(
      session.id,
      auth.refreshTtlSeconds,
    );

    if (!rotated) {
      throw new UnauthorizedException('That refresh token is not valid');
    }

    return {
      user,
      accessToken: await this.signAccessToken(user, session.id),
      accessTokenExpiresIn: auth.accessTtlSeconds,
      refreshToken: rotated.refreshToken,
      refreshTokenExpiresIn: auth.refreshTtlSeconds,
    };
  }

  async logout(sessionId: string): Promise<void> {
    await this.identityRepository.revokeSession(sessionId);
  }

  private async issueSession(
    user: AuthUser,
    context: RequestContext,
  ): Promise<AuthSession> {
    const auth = getAuthConfig(this.configService);
    const { session, refreshToken } = await this.identityRepository.createSession(
      user.id,
      auth.refreshTtlSeconds,
      context,
    );

    return {
      user,
      accessToken: await this.signAccessToken(user, session.id),
      accessTokenExpiresIn: auth.accessTtlSeconds,
      refreshToken,
      refreshTokenExpiresIn: auth.refreshTtlSeconds,
    };
  }

  private signAccessToken(user: AuthUser, sessionId: string): Promise<string> {
    return this.jwtService.signAsync({
      sub: user.id,
      email: user.email,
      sid: sessionId,
    });
  }
}
