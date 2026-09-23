import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type { CreateProjectCommand } from '../types/create-project-command.type';
import type { Project, ProjectRow } from '../types/project.type';
import { mapProjectRow } from '../utils/project.mapper';

const PROJECT_COLUMNS = `
  id::text,
  organization_id::text,
  name,
  slug,
  description,
  archived,
  created_at,
  updated_at
`;

@Injectable()
export class ProjectRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async create(command: CreateProjectCommand): Promise<Project> {
    const result = await this.pool.query<ProjectRow>(
      `
        INSERT INTO projects (organization_id, name, slug, description, created_by)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING ${PROJECT_COLUMNS}
      `,
      [
        command.organizationId,
        command.name,
        command.slug,
        command.description,
        command.createdBy,
      ],
    );

    return mapProjectRow(result.rows[0]);
  }

  async list(organizationId: string): Promise<Project[]> {
    const result = await this.pool.query<ProjectRow>(
      `
        SELECT ${PROJECT_COLUMNS}
        FROM projects
        WHERE organization_id = $1
        ORDER BY created_at
      `,
      [organizationId],
    );

    return result.rows.map(mapProjectRow);
  }

  /**
   * Always scoped by organization, never by id alone. A handler that has proved membership of organization A
   * cannot reach project B by guessing its identifier, because the tenant is part of the predicate.
   */
  async findById(organizationId: string, projectId: string): Promise<Project | null> {
    const result = await this.pool.query<ProjectRow>(
      `
        SELECT ${PROJECT_COLUMNS}
        FROM projects
        WHERE organization_id = $1 AND id = $2
      `,
      [organizationId, projectId],
    );

    const row = result.rows[0];

    return row ? mapProjectRow(row) : null;
  }

  async setArchived(
    organizationId: string,
    projectId: string,
    archived: boolean,
  ): Promise<Project | null> {
    const result = await this.pool.query<ProjectRow>(
      `
        UPDATE projects
        SET archived = $3, updated_at = now()
        WHERE organization_id = $1 AND id = $2
        RETURNING ${PROJECT_COLUMNS}
      `,
      [organizationId, projectId, archived],
    );

    const row = result.rows[0];

    return row ? mapProjectRow(row) : null;
  }
}
