import { createParamDecorator, ExecutionContext, ForbiddenException } from '@nestjs/common';
import type {
  AuthenticatedRequest,
  OrganizationMembershipContext,
} from '../types/authenticated-request.type';

export const CurrentMembership = createParamDecorator(
  (_data: unknown, context: ExecutionContext): OrganizationMembershipContext => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    if (!request.membership) {
      throw new ForbiddenException('Organization membership was not established');
    }

    return request.membership;
  },
);
