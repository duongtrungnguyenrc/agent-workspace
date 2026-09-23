import type { AuthUser, AuthUserRow } from '../types/auth-user.type';

export const mapAuthUserRow = (row: AuthUserRow): AuthUser => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name,
  status: row.status,
});
