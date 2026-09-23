import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type {
  Organization,
  OrganizationRow,
  OrganizationSummary,
  OrganizationSummaryRow,
} from '../types/organization.type';
import type { CreateOrganizationCommand } from '../types/create-organization-command.type';
import {
  mapOrganizationRow,
  mapOrganizationSummaryRow,
} from '../utils/organization.mapper';

@Injectable()
export class OrganizationRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async create(command: CreateOrganizationCommand): Promise<Organization> {
    const result = await this.pool.query<OrganizationRow>(
      `
        INSERT INTO organizations (name, slug, created_by)
        VALUES ($1, $2, $3)
        RETURNING id::text, name, slug, created_at, updated_at
      `,
      [command.name, command.slug, command.createdBy],
    );

    return mapOrganizationRow(result.rows[0]);
  }

  /** Only the organizations the caller belongs to. There is no listing that crosses tenants. */
  async listForUser(userId: string): Promise<OrganizationSummary[]> {
    const result = await this.pool.query<OrganizationSummaryRow>(
      `
        SELECT
          organizations.id::text,
          organizations.name,
          organizations.slug,
          organizations.created_at,
          organizations.updated_at,
          organization_members.role
        FROM organizations
        INNER JOIN organization_members
          ON organization_members.organization_id = organizations.id
        WHERE organization_members.user_id = $1
        ORDER BY organizations.created_at
      `,
      [userId],
    );

    return result.rows.map(mapOrganizationSummaryRow);
  }

  async findById(organizationId: string): Promise<Organization | null> {
    const result = await this.pool.query<OrganizationRow>(
      `
        SELECT id::text, name, slug, created_at, updated_at
        FROM organizations
        WHERE id = $1
      `,
      [organizationId],
    );

    const row = result.rows[0];

    return row ? mapOrganizationRow(row) : null;
  }

  async findBySlug(slug: string): Promise<Organization | null> {
    const result = await this.pool.query<OrganizationRow>(
      `
        SELECT id::text, name, slug, created_at, updated_at
        FROM organizations
        WHERE slug = $1
      `,
      [slug],
    );

    const row = result.rows[0];

    return row ? mapOrganizationRow(row) : null;
  }
}
