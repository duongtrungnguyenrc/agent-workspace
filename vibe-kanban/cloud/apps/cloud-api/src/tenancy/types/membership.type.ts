import type { OrganizationRole } from '../../common/types/organization-role.type';

export type Membership = {
  id: string;
  organizationId: string;
  userId: string;
  email: string;
  displayName: string;
  role: OrganizationRole;
  createdAt: string;
};

export type MembershipRow = {
  id: string;
  organization_id: string;
  user_id: string;
  email: string;
  display_name: string;
  role: OrganizationRole;
  created_at: Date;
};
