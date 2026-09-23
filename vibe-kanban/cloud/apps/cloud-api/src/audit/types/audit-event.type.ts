export type AuditOutcome = 'success' | 'failure' | 'denied';

/**
 * One material action, attributable to everything the roadmap asks an action to be attributable to.
 *
 * `metadata` is redacted before it is written, so an audit trail can be exported to an auditor without exporting
 * whatever happened to be in a prompt at the time.
 */
export type RecordAuditCommand = {
  organizationId: string | null;
  projectId?: string | null;
  actorUserId?: string | null;
  actorDeviceId?: string | null;
  action: string;
  subjectType: string;
  subjectId?: string | null;
  outcome?: AuditOutcome;
  metadata?: Record<string, unknown>;
};

export type AuditEvent = {
  id: string;
  organizationId: string | null;
  projectId: string | null;
  actorUserId: string | null;
  actorDeviceId: string | null;
  action: string;
  subjectType: string;
  subjectId: string | null;
  outcome: AuditOutcome;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type AuditEventRow = {
  id: string;
  organization_id: string | null;
  project_id: string | null;
  actor_user_id: string | null;
  actor_device_id: string | null;
  action: string;
  subject_type: string;
  subject_id: string | null;
  outcome: AuditOutcome;
  metadata: Record<string, unknown>;
  created_at: Date;
};
