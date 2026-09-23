import type {
  Organization,
  OrganizationRow,
  OrganizationSummary,
  OrganizationSummaryRow,
} from '../types/organization.type';

export const mapOrganizationRow = (row: OrganizationRow): Organization => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export const mapOrganizationSummaryRow = (
  row: OrganizationSummaryRow,
): OrganizationSummary => ({
  ...mapOrganizationRow(row),
  role: row.role,
});
