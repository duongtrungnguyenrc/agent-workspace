import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type {
  AuthUser,
  AuthUserRow,
  CredentialUser,
  CredentialUserRow,
} from '../types/auth-user.type';
import type { RegisterUserCommand } from '../types/register-user-command.type';
import type { UserSession, UserSessionRow } from '../types/session.type';
import { mapAuthUserRow } from '../utils/auth-user.mapper';

/** Tokens are never stored in the clear, so a database dump is not a list of live sessions. */
const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

@Injectable()
export class IdentityRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async register(command: RegisterUserCommand): Promise<AuthUser> {
    const result = await this.pool.query<AuthUserRow>(
      `
        INSERT INTO users (email, display_name, password_hash)
        VALUES ($1, $2, $3)
        RETURNING id::text, email, display_name, status
      `,
      [command.email, command.displayName, command.passwordHash],
    );

    return mapAuthUserRow(result.rows[0]);
  }

  async findCredentialUserByEmail(email: string): Promise<CredentialUser | null> {
    const result = await this.pool.query<CredentialUserRow>(
      `
        SELECT id::text, email, display_name, status, password_hash
        FROM users
        WHERE lower(email) = lower($1) AND status = 'ACTIVE'
        LIMIT 1
      `,
      [email],
    );

    const row = result.rows[0];

    return row ? { ...mapAuthUserRow(row), passwordHash: row.password_hash } : null;
  }

  async findByEmail(email: string): Promise<AuthUser | null> {
    const result = await this.pool.query<AuthUserRow>(
      `
        SELECT id::text, email, display_name, status
        FROM users
        WHERE lower(email) = lower($1)
        LIMIT 1
      `,
      [email],
    );

    const row = result.rows[0];

    return row ? mapAuthUserRow(row) : null;
  }

  async findById(userId: string): Promise<AuthUser | null> {
    const result = await this.pool.query<AuthUserRow>(
      `
        SELECT id::text, email, display_name, status
        FROM users
        WHERE id = $1
      `,
      [userId],
    );

    const row = result.rows[0];

    return row ? mapAuthUserRow(row) : null;
  }

  async markLogin(userId: string): Promise<void> {
    await this.pool.query(
      'UPDATE users SET last_logged_in_at = now(), updated_at = now() WHERE id = $1',
      [userId],
    );
  }

  async createSession(
    userId: string,
    ttlSeconds: number,
    context: { userAgent: string; remoteAddress: string },
  ): Promise<{ session: UserSession; refreshToken: string }> {
    const refreshToken = `${randomUUID()}.${randomUUID()}`;
    const result = await this.pool.query<UserSessionRow>(
      `
        INSERT INTO user_sessions (user_id, refresh_token_hash, user_agent, remote_address, expires_at)
        VALUES ($1, $2, $3, $4, now() + ($5::int * interval '1 second'))
        RETURNING id::text, user_id::text, expires_at
      `,
      [
        userId,
        hashToken(refreshToken),
        context.userAgent.slice(0, 500),
        context.remoteAddress.slice(0, 100),
        ttlSeconds,
      ],
    );

    const row = result.rows[0];

    return {
      session: {
        id: row.id,
        userId: row.user_id,
        expiresAt: row.expires_at.toISOString(),
      },
      refreshToken,
    };
  }

  /**
   * Looks the session up by the token's hash and, in the same statement, refuses one that is expired or revoked.
   * Doing it in SQL rather than in the service removes the window where a caller reads a live row and acts on it
   * a moment after it was revoked.
   */
  async findLiveSessionByRefreshToken(refreshToken: string): Promise<UserSession | null> {
    const result = await this.pool.query<UserSessionRow>(
      `
        SELECT id::text, user_id::text, expires_at
        FROM user_sessions
        WHERE refresh_token_hash = $1
          AND revoked_at IS NULL
          AND expires_at > now()
        LIMIT 1
      `,
      [hashToken(refreshToken)],
    );

    const row = result.rows[0];

    return row
      ? { id: row.id, userId: row.user_id, expiresAt: row.expires_at.toISOString() }
      : null;
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.pool.query(
      'UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL',
      [sessionId],
    );
  }

  async rotateSession(
    sessionId: string,
    ttlSeconds: number,
  ): Promise<{ refreshToken: string } | null> {
    const refreshToken = `${randomUUID()}.${randomUUID()}`;
    const result = await this.pool.query<{ id: string }>(
      `
        UPDATE user_sessions
        SET refresh_token_hash = $2,
            expires_at = now() + ($3::int * interval '1 second')
        WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()
        RETURNING id::text
      `,
      [sessionId, hashToken(refreshToken), ttlSeconds],
    );

    return result.rows[0] ? { refreshToken } : null;
  }
}
