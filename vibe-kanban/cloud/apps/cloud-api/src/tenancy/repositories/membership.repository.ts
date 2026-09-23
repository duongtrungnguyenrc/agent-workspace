import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type { OrganizationRole } from '../../common/types/organization-role.type';
import type { Membership, MembershipRow } from '../types/membership.type';
import { mapMembershipRow } from '../utils/membership.mapper';

@Injectable()
export class MembershipRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  /**
   * The single membership lookup every authorization decision routes through. It is deliberately narrow: it
   * answers "does this user hold a role in this organization" and nothing else, so it can be called on every
   * request without pulling rows nobody reads.
   */
  async findMembership(
    organizationId: string,
    userId: string,
  ): Promise<{ role: OrganizationRole } | null> {
    const result = await this.pool.query<{ role: OrganizationRole }>(
      `
        SELECT role
        FROM organization_members
        WHERE organization_id = $1 AND user_id = $2
        LIMIT 1
      `,
      [organizationId, userId],
    );

    return result.rows[0] ?? null;
  }

  async listMembers(organizationId: string): Promise<Membership[]> {
    const result = await this.pool.query<MembershipRow>(
      `
        SELECT
          organization_members.id::text,
          organization_members.organization_id::text,
          organization_members.user_id::text,
          users.email,
          users.display_name,
          organization_members.role,
          organization_members.created_at
        FROM organization_members
        INNER JOIN users ON users.id = organization_members.user_id
        WHERE organization_members.organization_id = $1
        ORDER BY organization_members.created_at
      `,
      [organizationId],
    );

    return result.rows.map(mapMembershipRow);
  }

  async addMember(
    organizationId: string,
    userId: string,
    role: OrganizationRole,
    invitedBy: string | null,
  ): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO organization_members (organization_id, user_id, role, invited_by)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (organization_id, user_id) DO UPDATE
        SET role = EXCLUDED.role, updated_at = now()
      `,
      [organizationId, userId, role, invitedBy],
    );
  }

  async removeMember(organizationId: string, userId: string): Promise<void> {
    await this.pool.query(
      'DELETE FROM organization_members WHERE organization_id = $1 AND user_id = $2',
      [organizationId, userId],
    );
  }

  /**
   * Used before demoting or removing somebody. An organization that loses its last owner cannot be administered
   * again, so the service refuses the change rather than leaving the tenant stranded.
   */
  async countOwners(organizationId: string): Promise<number> {
    const result = await this.pool.query<{ count: string }>(
      `
        SELECT count(*)::text AS count
        FROM organization_members
        WHERE organization_id = $1 AND role = 'owner'
      `,
      [organizationId],
    );

    return Number(result.rows[0]?.count ?? '0');
  }
}
