import type { DeviceCapability } from '@vibe-kanban-cloud/contracts';

/**
 * A workspace as the cloud stores it.
 *
 * This type is the single most important consequence of the trust boundary: it has a `displayName` and a
 * `remoteFingerprint`, and no field that could hold `/Users/someone/code/project`. Everything that needs the real
 * directory runs inside Electron, which looks it up by `id`.
 */
export type Workspace = {
  id: string;
  organizationId: string;
  projectId: string;
  displayName: string;
  remoteFingerprint: string | null;
  defaultBranch: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WorkspaceRow = {
  id: string;
  organization_id: string;
  project_id: string;
  display_name: string;
  remote_fingerprint: string | null;
  default_branch: string | null;
  created_at: Date;
  updated_at: Date;
};

/** What one device reported about one workspace the last time it connected. */
export type WorkspaceBinding = {
  deviceId: string;
  deviceName: string;
  workspaceId: string;
  available: boolean;
  branch: string | null;
  remoteFingerprint: string | null;
  capabilities: DeviceCapability[];
  lastReportedAt: string;
};

export type WorkspaceBindingRow = {
  device_id: string;
  device_name: string;
  workspace_id: string;
  available: boolean;
  branch: string | null;
  remote_fingerprint: string | null;
  capabilities: DeviceCapability[];
  last_reported_at: Date;
};

export type WorkspaceWithBindings = Workspace & {
  bindings: WorkspaceBinding[];
};

export type CreateWorkspaceCommand = {
  organizationId: string;
  projectId: string;
  displayName: string;
  remoteFingerprint: string | null;
  defaultBranch: string | null;
  createdBy: string;
};

export type ReportWorkspaceCommand = {
  deviceId: string;
  organizationId: string;
  workspaceId: string;
  available: boolean;
  branch: string | null;
  remoteFingerprint: string | null;
  capabilities: DeviceCapability[];
};
