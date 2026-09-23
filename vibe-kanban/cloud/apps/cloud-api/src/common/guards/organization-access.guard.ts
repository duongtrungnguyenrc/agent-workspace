import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { REQUIRED_ROLE_KEY } from '../decorators/require-role.decorator';
import { MembershipRepository } from '../../tenancy/repositories/membership.repository';
import { roleAtLeast } from '../types/organization-role.type';
import type { OrganizationRole } from '../types/organization-role.type';
import type { AuthenticatedRequest } from '../types/authenticated-request.type';

/**
 * Turns "this caller is signed in" into "this caller may act on this organization, at this level".
 *
 * Every tenant-owned route carries `:organizationId` in its path, which is what makes this check uniform: there
 * is one place the tenant comes from, so there is one place it can be got wrong. A caller who is not a member
 * gets the same answer as a caller asking about an organization that does not exist, so the API cannot be used
 * to enumerate tenants.
 */
@Injectable()
export class OrganizationAccessGuard implements CanActivate {
  constructor(
    private readonly membershipRepository: MembershipRepository,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    if (!request.user) {
      throw new UnauthorizedException('Authentication is required');
    }

    const organizationId = (request.params as Record<string, string>)?.organizationId;

    if (!organizationId) {
      throw new ForbiddenException('The route does not name an organization');
    }

    const membership = await this.membershipRepository.findMembership(
      organizationId,
      request.user.userId,
    );

    if (!membership) {
      throw new ForbiddenException('Organization not found');
    }

    const required =
      this.reflector.getAllAndOverride<OrganizationRole>(REQUIRED_ROLE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'viewer';

    if (!roleAtLeast(membership.role, required)) {
      throw new ForbiddenException(`This action requires the ${required} role`);
    }

    request.membership = { organizationId, role: membership.role };

    return true;
  }
}
