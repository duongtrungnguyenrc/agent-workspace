import type {
  CommandKind,
  CommandState,
  EventKind,
  PermissionScope,
  ProtocolError,
  RunState,
} from '@vibe-kanban-cloud/contracts';

export type RunRuntime = 'codex' | 'claude-code' | 'echo';

export type Run = {
  id: string;
  organizationId: string;
  projectId: string;
  workspaceId: string;
  deviceId: string | null;
  approvalId: string | null;
  requestedBy: string;
  runtime: RunRuntime;
  prompt: string;
  permission: PermissionScope;
  state: RunState;
  idempotencyKey: string;
  resumeId: string | null;
  lastError: ProtocolError | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type RunRow = {
  id: string;
  organization_id: string;
  project_id: string;
  workspace_id: string;
  device_id: string | null;
  approval_id: string | null;
  requested_by: string;
  runtime: RunRuntime;
  prompt: string;
  permission: PermissionScope;
  state: RunState;
  idempotency_key: string;
  resume_id: string | null;
  last_error: ProtocolError | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
};

export type CreateRunCommand = {
  organizationId: string;
  projectId: string;
  workspaceId: string;
  requestedBy: string;
  runtime: RunRuntime;
  prompt: string;
  permission: PermissionScope;
  approvalId: string | null;
  idempotencyKey: string;
  instructionFiles: string[];
  skills: string[];
};

export type RunCommandRecord = {
  id: string;
  runId: string;
  organizationId: string;
  deviceId: string;
  workspaceId: string;
  kind: CommandKind;
  idempotencyKey: string;
  state: CommandState;
  envelope: Record<string, unknown>;
  issuedAt: string;
  expiresAt: string;
  attempts: number;
  rejectionReason: string | null;
};

export type RunCommandRow = {
  id: string;
  run_id: string;
  organization_id: string;
  device_id: string;
  workspace_id: string;
  kind: CommandKind;
  idempotency_key: string;
  state: CommandState;
  envelope: Record<string, unknown>;
  issued_at: Date;
  expires_at: Date;
  attempts: number;
  rejection_reason: string | null;
};

export type StoredRunEvent = {
  runId: string;
  sequence: number;
  eventId: string;
  commandId: string | null;
  kind: EventKind;
  payload: Record<string, unknown>;
  localSequence: number;
  emittedAt: string;
  receivedAt: string;
};

export type StoredRunEventRow = {
  run_id: string;
  sequence: string;
  event_id: string;
  command_id: string | null;
  kind: EventKind;
  payload: Record<string, unknown>;
  local_sequence: string;
  emitted_at: Date;
  received_at: Date;
};

export type RunQuestion = {
  id: string;
  runId: string;
  requestId: string;
  prompt: string;
  sensitive: boolean;
  askedAt: string;
  answeredAt: string | null;
};

export type RunQuestionRow = {
  id: string;
  run_id: string;
  request_id: string;
  prompt: string;
  sensitive: boolean;
  asked_at: Date;
  answered_at: Date | null;
};
