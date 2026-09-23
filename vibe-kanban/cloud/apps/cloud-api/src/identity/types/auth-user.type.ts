export type AuthUserStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED';

export type AuthUser = {
  id: string;
  email: string;
  displayName: string;
  status: AuthUserStatus;
};

export type AuthUserRow = {
  id: string;
  email: string;
  display_name: string;
  status: AuthUserStatus;
};

export type CredentialUserRow = AuthUserRow & {
  password_hash: string | null;
};

export type CredentialUser = AuthUser & {
  passwordHash: string | null;
};
