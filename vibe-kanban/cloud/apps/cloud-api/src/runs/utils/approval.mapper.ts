import type { Approval, ApprovalRow } from '../types/approval.type';

export const mapApprovalRow = (row: ApprovalRow): Approval => ({
  id: row.id,
  organizationId: row.organization_id,
  projectId: row.project_id,
  planRevision: row.plan_revision,
  planText: row.plan_text,
  requestedPermission: row.requested_permission,
  state: row.state,
  requestedBy: row.requested_by,
  decidedBy: row.decided_by,
  decidedAt: row.decided_at?.toISOString() ?? null,
  decisionNote: row.decision_note,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});
