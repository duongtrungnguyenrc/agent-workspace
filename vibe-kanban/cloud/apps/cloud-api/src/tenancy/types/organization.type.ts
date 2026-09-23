import type { OrganizationRole } from '../../common/types/organization-role.type';

export type Organization = {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  updatedAt: string;
};

export type OrganizationRow = {
  id: string;
  name: string;
  slug: string;
  created_at: Date;
  updated_at: Date;
};

/** An organization as one member sees it: the tenant plus that member's own authority in it. */
export type OrganizationSummary = Organization & {
  role: OrganizationRole;
};

export type OrganizationSummaryRow = OrganizationRow & {
  role: OrganizationRole;
};
