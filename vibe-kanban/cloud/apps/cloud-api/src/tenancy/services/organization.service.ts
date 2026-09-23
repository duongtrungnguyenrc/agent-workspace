import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Transactional } from '@nestplatform/transactional';
import { AuditService } from '../../audit/services/audit.service';
import { IdentityRepository } from '../../identity/repositories/identity.repository';
import { MembershipRepository } from '../repositories/membership.repository';
import { OrganizationRepository } from '../repositories/organization.repository';
import type { OrganizationRole } from '../../common/types/organization-role.type';
import type { Membership } from '../types/membership.type';
import type { Organization, OrganizationSummary } from '../types/organization.type';
import { toSlug } from '../utils/slug.util';

@Injectable()
export class OrganizationService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly membershipRepository: MembershipRepository,
    private readonly identityRepository: IdentityRepository,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Creating an organization and becoming its owner is one transaction. Half of it — a tenant with no members —
   * would be unreachable and unadministrable, so it must not be possible to commit.
   */
  @Transactional()
  async create(
    name: string,
    slug: string | undefined,
    createdBy: string,
  ): Promise<Organization> {
    const resolvedSlug = slug ?? toSlug(name);

    if (!resolvedSlug) {
      throw new BadRequestException('The organization name produced an empty slug');
    }

    if (await this.organizationRepository.findBySlug(resolvedSlug)) {
      throw new ConflictException('That organization slug is already taken');
    }

    const organization = await this.organizationRepository.create({
      name,
      slug: resolvedSlug,
      createdBy,
    });

    await this.membershipRepository.addMember(organization.id, createdBy, 'owner', null);
    await this.auditService.record({
      organizationId: organization.id,
      actorUserId: createdBy,
      action: 'organization.created',
      subjectType: 'organization',
      subjectId: organization.id,
      metadata: { slug: organization.slug },
    });

    return organization;
  }

  listForUser(userId: string): Promise<OrganizationSummary[]> {
    return this.organizationRepository.listForUser(userId);
  }

  async get(organizationId: string): Promise<Organization> {
    const organization = await this.organizationRepository.findById(organizationId);

    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    return organization;
  }

  listMembers(organizationId: string): Promise<Membership[]> {
    return this.membershipRepository.listMembers(organizationId);
  }

  @Transactional()
  async upsertMember(
    organizationId: string,
    email: string,
    role: OrganizationRole,
    actorUserId: string,
  ): Promise<Membership[]> {
    const user = await this.identityRepository.findByEmail(email);

    if (!user) {
      throw new NotFoundException('No account exists for that email address');
    }

    const existing = await this.membershipRepository.findMembership(
      organizationId,
      user.id,
    );

    // Demoting the last owner would leave nobody able to restore the role, so it is refused rather than warned about.
    if (
      existing?.role === 'owner' &&
      role !== 'owner' &&
      (await this.membershipRepository.countOwners(organizationId)) <= 1
    ) {
      throw new ConflictException('An organization must keep at least one owner');
    }

    await this.membershipRepository.addMember(organizationId, user.id, role, actorUserId);
    await this.auditService.record({
      organizationId,
      actorUserId,
      action: existing ? 'organization.member.role_changed' : 'organization.member.added',
      subjectType: 'user',
      subjectId: user.id,
      metadata: { role, previousRole: existing?.role ?? null },
    });

    return this.membershipRepository.listMembers(organizationId);
  }

  @Transactional()
  async removeMember(
    organizationId: string,
    userId: string,
    actorUserId: string,
  ): Promise<void> {
    const existing = await this.membershipRepository.findMembership(organizationId, userId);

    if (!existing) {
      throw new NotFoundException('That user is not a member of this organization');
    }

    if (
      existing.role === 'owner' &&
      (await this.membershipRepository.countOwners(organizationId)) <= 1
    ) {
      throw new ConflictException('An organization must keep at least one owner');
    }

    await this.membershipRepository.removeMember(organizationId, userId);
    await this.auditService.record({
      organizationId,
      actorUserId,
      action: 'organization.member.removed',
      subjectType: 'user',
      subjectId: userId,
      metadata: { previousRole: existing.role },
    });
  }
}
