import type { AuthUser } from './auth-user.type';

/**
 * What a successful sign-in returns.
 *
 * The access token is short-lived and carried in an `Authorization` header; the refresh token is long-lived and
 * only ever exchanged at the refresh endpoint. Only the refresh token's hash is stored, so the database cannot
 * be used to mint sessions.
 */
export type AuthSession = {
  user: AuthUser;
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresIn: number;
};
