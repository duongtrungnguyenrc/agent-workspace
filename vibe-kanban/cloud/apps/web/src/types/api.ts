import type {
  PermissionScope,
  ProtocolError,
  RunState,
  EventKind,
} from '@vibe-kanban-cloud/contracts';

export type AuthUser = {
  id: string;
  email: string;
  displayName: string;
};

export type AuthSession = {
  user: AuthUser;
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresIn: number;
};

export type OrganizationSummary = {
  id: string;
  name: string;
  slug: string;
  role: 'viewer' | 'reviewer' | 'developer' | 'admin' | 'owner';
};

export type Project = {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  description: string;
  archived: boolean;
};

export type Device = {
  id: string;
  name: string;
  platform: string;
  appVersion: string;
  state: 'enrolled' | 'online' | 'offline' | 'revoked';
  lastSeenAt: string | null;
  revokedAt: string | null;
};

export type Workspace = {
  id: string;
  projectId: string;
  displayName: string;
  remoteFingerprint: string | null;
  defaultBranch: string | null;
};

export type Approval = {
  id: string;
  planRevision: string;
  planText: string;
  requestedPermission: PermissionScope;
  state: 'pending' | 'approved' | 'rejected' | 'invalidated';
  decidedAt: string | null;
};

export type Run = {
  id: string;
  projectId: string;
  workspaceId: string;
  deviceId: string | null;
  runtime: string;
  prompt: string;
  permission: PermissionScope;
  state: RunState;
  lastError: ProtocolError | null;
  createdAt: string;
  completedAt: string | null;
};

export type RunEvent = {
  runId: string;
  sequence: number;
  eventId: string;
  kind: EventKind;
  payload: Record<string, unknown>;
  emittedAt: string;
};

export type RunQuestion = {
  id: string;
  requestId: string;
  prompt: string;
  sensitive: boolean;
  askedAt: string;
};
