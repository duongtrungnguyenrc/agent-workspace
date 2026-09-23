import { SetMetadata } from '@nestjs/common';
import type { OrganizationRole } from '../types/organization-role.type';

export const REQUIRED_ROLE_KEY = 'auth:required-role';

/** The least authority a caller needs on the organization the route addresses. */
export const RequireRole = (role: OrganizationRole) => SetMetadata(REQUIRED_ROLE_KEY, role);
