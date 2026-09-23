import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type {
  AuditEvent,
  AuditEventRow,
  RecordAuditCommand,
} from '../types/audit-event.type';

@Injectable()
export class AuditRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async record(command: RecordAuditCommand): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO audit_events (
          organization_id, project_id, actor_user_id, actor_device_id,
          action, subject_type, subject_id, outcome, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::jsonb, '{}'::jsonb))
      `,
      [
        command.organizationId,
        command.projectId ?? null,
        command.actorUserId ?? null,
        command.actorDeviceId ?? null,
        command.action,
        command.subjectType,
        command.subjectId ?? null,
        command.outcome ?? 'success',
        JSON.stringify(command.metadata ?? {}),
      ],
    );
  }

  async list(organizationId: string, limit: number): Promise<AuditEvent[]> {
    const result = await this.pool.query<AuditEventRow>(
      `
        SELECT
          id::text, organization_id::text, project_id::text, actor_user_id::text,
          actor_device_id::text, action, subject_type, subject_id, outcome, metadata, created_at
        FROM audit_events
        WHERE organization_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2
      `,
      [organizationId, limit],
    );

    return result.rows.map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      projectId: row.project_id,
      actorUserId: row.actor_user_id,
      actorDeviceId: row.actor_device_id,
      action: row.action,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      outcome: row.outcome,
      metadata: row.metadata,
      createdAt: row.created_at.toISOString(),
    }));
  }
}
