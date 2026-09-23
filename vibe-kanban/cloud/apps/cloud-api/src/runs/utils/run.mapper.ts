import type {
  Run,
  RunCommandRecord,
  RunCommandRow,
  RunQuestion,
  RunQuestionRow,
  RunRow,
  StoredRunEvent,
  StoredRunEventRow,
} from '../types/run.type';

export const mapRunRow = (row: RunRow): Run => ({
  id: row.id,
  organizationId: row.organization_id,
  projectId: row.project_id,
  workspaceId: row.workspace_id,
  deviceId: row.device_id,
  approvalId: row.approval_id,
  requestedBy: row.requested_by,
  runtime: row.runtime,
  prompt: row.prompt,
  permission: row.permission,
  state: row.state,
  idempotencyKey: row.idempotency_key,
  resumeId: row.resume_id,
  lastError: row.last_error,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  completedAt: row.completed_at?.toISOString() ?? null,
});

export const mapRunCommandRow = (row: RunCommandRow): RunCommandRecord => ({
  id: row.id,
  runId: row.run_id,
  organizationId: row.organization_id,
  deviceId: row.device_id,
  workspaceId: row.workspace_id,
  kind: row.kind,
  idempotencyKey: row.idempotency_key,
  state: row.state,
  envelope: row.envelope,
  issuedAt: row.issued_at.toISOString(),
  expiresAt: row.expires_at.toISOString(),
  attempts: row.attempts,
  rejectionReason: row.rejection_reason,
});

export const mapStoredRunEventRow = (row: StoredRunEventRow): StoredRunEvent => ({
  runId: row.run_id,
  // bigint arrives as a string from node-postgres, because a JavaScript number cannot hold every bigint. These
  // sequences stay far inside the safe range, so converting at the boundary is correct and keeps callers simple.
  sequence: Number(row.sequence),
  eventId: row.event_id,
  commandId: row.command_id,
  kind: row.kind,
  payload: row.payload,
  localSequence: Number(row.local_sequence),
  emittedAt: row.emitted_at.toISOString(),
  receivedAt: row.received_at.toISOString(),
});

export const mapRunQuestionRow = (row: RunQuestionRow): RunQuestion => ({
  id: row.id,
  runId: row.run_id,
  requestId: row.request_id,
  prompt: row.prompt,
  sensitive: row.sensitive,
  askedAt: row.asked_at.toISOString(),
  answeredAt: row.answered_at?.toISOString() ?? null,
});
