import type { PermissionScope } from '@vibe-kanban-cloud/contracts';

export type ApprovalState = 'pending' | 'approved' | 'rejected' | 'invalidated';

/**
 * An approval is a decision about one exact plan.
 *
 * `planRevision` is the digest of `planText`. Execution carries the revision into the signed command, and the
 * cloud refuses to dispatch when the two no longer agree, so editing a plan cannot inherit its old approval.
 */
export type Approval = {
  id: string;
  organizationId: string;
  projectId: string;
  planRevision: string;
  planText: string;
  requestedPermission: PermissionScope;
  state: ApprovalState;
  requestedBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ApprovalRow = {
  id: string;
  organization_id: string;
  project_id: string;
  plan_revision: string;
  plan_text: string;
  requested_permission: PermissionScope;
  state: ApprovalState;
  requested_by: string;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  created_at: Date;
  updated_at: Date;
};

export type CreateApprovalCommand = {
  organizationId: string;
  projectId: string;
  planText: string;
  requestedPermission: PermissionScope;
  requestedBy: string;
};
