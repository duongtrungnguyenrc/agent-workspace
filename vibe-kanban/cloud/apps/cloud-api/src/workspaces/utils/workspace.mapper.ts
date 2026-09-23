import type {
  Workspace,
  WorkspaceBinding,
  WorkspaceBindingRow,
  WorkspaceRow,
} from '../types/workspace.type';

export const mapWorkspaceRow = (row: WorkspaceRow): Workspace => ({
  id: row.id,
  organizationId: row.organization_id,
  projectId: row.project_id,
  displayName: row.display_name,
  remoteFingerprint: row.remote_fingerprint,
  defaultBranch: row.default_branch,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export const mapWorkspaceBindingRow = (row: WorkspaceBindingRow): WorkspaceBinding => ({
  deviceId: row.device_id,
  deviceName: row.device_name,
  workspaceId: row.workspace_id,
  available: row.available,
  branch: row.branch,
  remoteFingerprint: row.remote_fingerprint,
  capabilities: row.capabilities ?? [],
  lastReportedAt: row.last_reported_at.toISOString(),
});
