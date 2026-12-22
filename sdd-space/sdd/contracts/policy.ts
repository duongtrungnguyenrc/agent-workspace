import { z } from "zod";
import { contentHash, id, revisionRef } from "./v0.ts";

export const policyReason = z.enum([
  "capability_granted",
  "lease_inactive",
  "step_capability_mismatch",
  "capability_not_declared",
  "executor_action_not_allowed",
  "context_or_approval_stale",
  "repository_head_changed",
  "repository_head_unavailable",
  "repository_head_check_missing",
  "delivery_evidence_unavailable",
  "commit_approval_required",
  "repository_not_allowed",
  "tool_not_enabled",
  "checkpoint_changed",
  "delivery_paths_allowed",
  "delivery_path_check_missing",
  "protected_configuration",
  "delivery_path_not_allowed",
  "invalid_repository_path",
]);

export const managedPolicyDecision = z.strictObject({
  outcome: z.enum(["allow", "deny"]),
  reason: policyReason,
  enforcement: z.literal("managed"),
});

export const workflowPolicyPreview = z.strictObject({
  decision: managedPolicyDecision,
  policy: revisionRef,
  configuration: revisionRef,
  capability: id,
  action: id,
  context: revisionRef.optional(),
  approval: revisionRef.optional(),
});

export const policyAuditEntry = managedPolicyDecision.extend({
  changedPathsHash: contentHash.optional(),
  sequence: z.int().positive(),
  actorId: id,
  occurredAt: z.iso.datetime(),
  phase: z.enum(["queue", "dispatch", "delivery", "completion", "mcp"]),
  resource: id,
  step: id,
  ordinal: z.int().positive(),
  version: z.int().positive(),
  workflow: revisionRef,
  workItem: revisionRef,
  configuration: revisionRef,
  policy: revisionRef,
  context: revisionRef.optional(),
  approval: revisionRef.optional(),
});

export const policyAudit = z.strictObject({
  decisions: z.array(policyAuditEntry).max(100),
  nextAfter: z.int().positive().nullable(),
});
