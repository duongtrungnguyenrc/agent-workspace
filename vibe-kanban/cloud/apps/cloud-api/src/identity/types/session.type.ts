export type UserSession = {
  id: string;
  userId: string;
  expiresAt: string;
};

export type UserSessionRow = {
  id: string;
  user_id: string;
  expires_at: Date;
};
