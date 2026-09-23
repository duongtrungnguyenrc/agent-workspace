import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type { ProtocolError, RunState } from '@vibe-kanban-cloud/contracts';
import { canTransitionRun, isRunTerminal } from '@vibe-kanban-cloud/contracts';
import type { CreateRunCommand, Run, RunRow } from '../types/run.type';
import { mapRunRow } from '../utils/run.mapper';

const RUN_COLUMNS = `
  id::text,
  organization_id::text,
  project_id::text,
  workspace_id::text,
  device_id::text,
  approval_id::text,
  requested_by::text,
  runtime,
  prompt,
  permission,
  state,
  idempotency_key,
  resume_id,
  last_error,
  created_at,
  updated_at,
  completed_at
`;

@Injectable()
export class RunRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  /**
   * Creates the run, or returns the existing one with the same idempotency key.
   *
   * `ON CONFLICT DO NOTHING` followed by a read is deliberate: a plain upsert would bump `updated_at` on the
   * original run and make a retry look like new activity, when the honest answer to "create this again" is
   * "here is the one you already created".
   */
  async create(command: CreateRunCommand): Promise<{ run: Run; created: boolean }> {
    const inserted = await this.pool.query<RunRow>(
      `
        INSERT INTO runs (
          organization_id, project_id, workspace_id, requested_by,
          runtime, prompt, permission, approval_id, idempotency_key
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
        ON CONFLICT (project_id, idempotency_key) DO NOTHING
        RETURNING ${RUN_COLUMNS}
      `,
      [
        command.organizationId,
        command.projectId,
        command.workspaceId,
        command.requestedBy,
        command.runtime,
        command.prompt,
        JSON.stringify(command.permission),
        command.approvalId,
        command.idempotencyKey,
      ],
    );

    if (inserted.rows[0]) {
      return { run: mapRunRow(inserted.rows[0]), created: true };
    }

    const existing = await this.pool.query<RunRow>(
      `
        SELECT ${RUN_COLUMNS}
        FROM runs
        WHERE project_id = $1 AND idempotency_key = $2
      `,
      [command.projectId, command.idempotencyKey],
    );

    return { run: mapRunRow(existing.rows[0]), created: false };
  }

  async findById(organizationId: string, runId: string): Promise<Run | null> {
    const result = await this.pool.query<RunRow>(
      `
        SELECT ${RUN_COLUMNS}
        FROM runs
        WHERE organization_id = $1 AND id = $2
      `,
      [organizationId, runId],
    );

    const row = result.rows[0];

    return row ? mapRunRow(row) : null;
  }

  /**
   * Reads a run by identifier alone, for the background sweeps.
   *
   * Every other read is scoped by organization or by device, because every other caller is acting on somebody's
   * behalf. The sweeps act on the platform's behalf and have no membership to check, so this one is deliberately
   * unscoped and deliberately not exposed through any controller.
   */
  async findByIdUnscoped(runId: string): Promise<Run | null> {
    const result = await this.pool.query<RunRow>(
      `
        SELECT ${RUN_COLUMNS}
        FROM runs
        WHERE id = $1
      `,
      [runId],
    );

    const row = result.rows[0];

    return row ? mapRunRow(row) : null;
  }

  /** Used by the device path, which has proved a device rather than an organization membership. */
  async findByIdForDevice(runId: string, deviceId: string): Promise<Run | null> {
    const result = await this.pool.query<RunRow>(
      `
        SELECT ${RUN_COLUMNS}
        FROM runs
        WHERE id = $1 AND device_id = $2
      `,
      [runId, deviceId],
    );

    const row = result.rows[0];

    return row ? mapRunRow(row) : null;
  }

  async listForProject(
    organizationId: string,
    projectId: string,
    limit: number,
  ): Promise<Run[]> {
    const result = await this.pool.query<RunRow>(
      `
        SELECT ${RUN_COLUMNS}
        FROM runs
        WHERE organization_id = $1 AND project_id = $2
        ORDER BY created_at DESC
        LIMIT $3
      `,
      [organizationId, projectId, limit],
    );

    return result.rows.map(mapRunRow);
  }

  /**
   * Moves a run to a new state only if the transition is legal *and* the run is still in the state the caller
   * saw. Both halves matter: the first stops an impossible transition, the second stops two concurrent writers
   * from both believing they made it.
   */
  async transition(
    runId: string,
    from: RunState,
    to: RunState,
    patch: {
      deviceId?: string | null;
      resumeId?: string | null;
      lastError?: ProtocolError | null;
    } = {},
  ): Promise<Run | null> {
    if (!canTransitionRun(from, to)) {
      return null;
    }

    const result = await this.pool.query<RunRow>(
      `
        UPDATE runs
        SET state = $3,
            device_id = COALESCE($4, device_id),
            resume_id = COALESCE($5, resume_id),
            last_error = CASE WHEN $6::jsonb IS NULL THEN last_error ELSE $6::jsonb END,
            completed_at = CASE WHEN $7 THEN now() ELSE completed_at END,
            updated_at = now()
        WHERE id = $1 AND state = $2
        RETURNING ${RUN_COLUMNS}
      `,
      [
        runId,
        from,
        to,
        patch.deviceId ?? null,
        patch.resumeId ?? null,
        patch.lastError ? JSON.stringify(patch.lastError) : null,
        isRunTerminal(to),
      ],
    );

    const row = result.rows[0];

    return row ? mapRunRow(row) : null;
  }

  /**
   * The reconciliation query after a device drops: every run the cloud still believes that device is working on.
   * Anything listed here either resumes when the device returns or is failed by the sweep.
   */
  async listActiveForDevice(deviceId: string): Promise<Run[]> {
    const result = await this.pool.query<RunRow>(
      `
        SELECT ${RUN_COLUMNS}
        FROM runs
        WHERE device_id = $1
          AND state NOT IN ('completed', 'failed', 'cancelled')
        ORDER BY created_at
      `,
      [deviceId],
    );

    return result.rows.map(mapRunRow);
  }
}
