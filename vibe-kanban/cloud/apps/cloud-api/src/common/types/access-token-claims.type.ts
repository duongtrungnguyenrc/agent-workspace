export type AccessTokenClaims = {
  sub: string;
  email: string;
  /** The session this token was minted for, so revoking the session invalidates refresh without a token blocklist. */
  sid: string;
  iat: number;
  exp: number;
};
