/**
 * Organization roles, ordered from least to most authority.
 *
 * Authorization compares ranks rather than names so a new role can be inserted without revisiting every guard.
 * A viewer reads; a reviewer additionally decides approvals; a developer additionally starts runs and enrolls
 * devices; an admin manages membership; an owner can hand the organization to someone else.
 */
export const ORGANIZATION_ROLES = ['viewer', 'reviewer', 'developer', 'admin', 'owner'] as const;

export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

const RANK: Record<OrganizationRole, number> = {
  viewer: 0,
  reviewer: 1,
  developer: 2,
  admin: 3,
  owner: 4,
};

export const roleAtLeast = (role: OrganizationRole, minimum: OrganizationRole): boolean =>
  RANK[role] >= RANK[minimum];

export const isOrganizationRole = (value: unknown): value is OrganizationRole =>
  typeof value === 'string' && (ORGANIZATION_ROLES as readonly string[]).includes(value);
