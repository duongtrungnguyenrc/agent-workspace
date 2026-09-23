import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import type { DeviceCapability } from '@vibe-kanban-cloud/contracts';
import type {
  CreateWorkspaceCommand,
  ReportWorkspaceCommand,
  Workspace,
  WorkspaceBinding,
  WorkspaceBindingRow,
  WorkspaceRow,
} from '../types/workspace.type';
import { mapWorkspaceBindingRow, mapWorkspaceRow } from '../utils/workspace.mapper';

const WORKSPACE_COLUMNS = `
  id::text,
  organization_id::text,
  project_id::text,
  display_name,
  remote_fingerprint,
  default_branch,
  created_at,
  updated_at
`;

@Injectable()
export class WorkspaceRepository {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async create(command: CreateWorkspaceCommand): Promise<Workspace> {
    const result = await this.pool.query<WorkspaceRow>(
      `
        INSERT INTO workspaces (
          organization_id, project_id, display_name, remote_fingerprint, default_branch, created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING ${WORKSPACE_COLUMNS}
      `,
      [
        command.organizationId,
        command.projectId,
        command.displayName,
        command.remoteFingerprint,
        command.defaultBranch,
        command.createdBy,
      ],
    );

    return mapWorkspaceRow(result.rows[0]);
  }

  async listForProject(organizationId: string, projectId: string): Promise<Workspace[]> {
    const result = await this.pool.query<WorkspaceRow>(
      `
        SELECT ${WORKSPACE_COLUMNS}
        FROM workspaces
        WHERE organization_id = $1 AND project_id = $2
        ORDER BY created_at
      `,
      [organizationId, projectId],
    );

    return result.rows.map(mapWorkspaceRow);
  }

  async findById(organizationId: string, workspaceId: string): Promise<Workspace | null> {
    const result = await this.pool.query<WorkspaceRow>(
      `
        SELECT ${WORKSPACE_COLUMNS}
        FROM workspaces
        WHERE organization_id = $1 AND id = $2
      `,
      [organizationId, workspaceId],
    );

    const row = result.rows[0];

    return row ? mapWorkspaceRow(row) : null;
  }

  async listBindings(workspaceId: string): Promise<WorkspaceBinding[]> {
    const result = await this.pool.query<WorkspaceBindingRow>(
      `
        SELECT
          device_workspaces.device_id::text,
          devices.name AS device_name,
          device_workspaces.workspace_id::text,
          device_workspaces.available,
          device_workspaces.branch,
          device_workspaces.remote_fingerprint,
          device_workspaces.capabilities,
          device_workspaces.last_reported_at
        FROM device_workspaces
        INNER JOIN devices ON devices.id = device_workspaces.device_id
        WHERE device_workspaces.workspace_id = $1 AND devices.revoked_at IS NULL
        ORDER BY device_workspaces.last_reported_at DESC
      `,
      [workspaceId],
    );

    return result.rows.map(mapWorkspaceBindingRow);
  }

  /**
   * Records what a connecting device says it can reach. Upserting rather than inserting means a device that
   * reconnects with a renamed branch updates its advertisement instead of accumulating stale rows.
   */
  async reportWorkspace(command: ReportWorkspaceCommand): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO device_workspaces (
          device_id, workspace_id, organization_id, available, branch, remote_fingerprint, capabilities, last_reported_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())
        ON CONFLICT (device_id, workspace_id) DO UPDATE
        SET available = EXCLUDED.available,
            branch = EXCLUDED.branch,
            remote_fingerprint = EXCLUDED.remote_fingerprint,
            capabilities = EXCLUDED.capabilities,
            last_reported_at = now()
      `,
      [
        command.deviceId,
        command.workspaceId,
        command.organizationId,
        command.available,
        command.branch,
        command.remoteFingerprint,
        JSON.stringify(command.capabilities),
      ],
    );
  }

  /** Marks every binding of a disconnecting device unavailable, so the scheduler stops considering it at once. */
  async markDeviceWorkspacesUnavailable(deviceId: string): Promise<void> {
    await this.pool.query(
      'UPDATE device_workspaces SET available = false, last_reported_at = now() WHERE device_id = $1',
      [deviceId],
    );
  }

  /**
   * The scheduling query: which devices could serve this workspace right now.
   *
   * Only devices that are online, unrevoked, currently advertising the workspace, and declaring the capability
   * the run needs. Anything else is not a candidate, and the caller reports "no eligible device" rather than
   * dispatching hopefully and failing later.
   */
  async findEligibleDevices(
    workspaceId: string,
    requiredCapability: DeviceCapability,
  ): Promise<Array<{ deviceId: string; lastReportedAt: string }>> {
    const result = await this.pool.query<{ device_id: string; last_reported_at: Date }>(
      `
        SELECT device_workspaces.device_id::text, device_workspaces.last_reported_at
        FROM device_workspaces
        INNER JOIN devices ON devices.id = device_workspaces.device_id
        WHERE device_workspaces.workspace_id = $1
          AND device_workspaces.available = true
          AND devices.revoked_at IS NULL
          AND devices.state = 'online'
          AND device_workspaces.capabilities ? $2
        ORDER BY device_workspaces.last_reported_at DESC
      `,
      [workspaceId, requiredCapability],
    );

    return result.rows.map((row) => ({
      deviceId: row.device_id,
      lastReportedAt: row.last_reported_at.toISOString(),
    }));
  }
}
