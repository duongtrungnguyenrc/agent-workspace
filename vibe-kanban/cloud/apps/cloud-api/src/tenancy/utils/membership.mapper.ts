import type { Membership, MembershipRow } from '../types/membership.type';

export const mapMembershipRow = (row: MembershipRow): Membership => ({
  id: row.id,
  organizationId: row.organization_id,
  userId: row.user_id,
  email: row.email,
  displayName: row.display_name,
  role: row.role,
  createdAt: row.created_at.toISOString(),
});
