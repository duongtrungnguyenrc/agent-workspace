import type { Request } from 'express';
import type { OrganizationRole } from './organization-role.type';

export type AuthenticatedUser = {
  userId: string;
  email: string;
  sessionId: string;
};

/**
 * What a guard proved about the caller, carried on the request rather than re-derived in each handler.
 *
 * `membership` is populated only once the organization guard has confirmed it, so a handler that reads it is a
 * handler the guard has already vouched for.
 */
export type OrganizationMembershipContext = {
  organizationId: string;
  role: OrganizationRole;
};

export type AuthenticatedRequest = Request & {
  user?: AuthenticatedUser;
  membership?: OrganizationMembershipContext;
};
