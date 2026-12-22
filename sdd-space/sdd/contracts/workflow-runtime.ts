import { z } from "zod";
import { comparisonValue, contextBundle, id, revisionRef } from "./v0.ts";
import { conflictSensitivity } from "./conflict-candidates.ts";

export const runtimeOutputs = z.record(id, z.json());

export const startWorkflowInput = z.strictObject({
  projectId: id,
  workflowId: id,
  workItem: revisionRef,
  requestId: id,
});

export const workflowCheckpoint = z.strictObject({
  runId: id,
  step: z.int().positive(),
  version: z.int().positive(),
});

export const workflowConflictResolution = z.strictObject({
  conflict: revisionRef,
  reviewedClaim: revisionRef.optional(),
  value: comparisonValue.optional(),
  statement: z.string().trim().min(1).max(20_000),
  rationale: z.string().trim().min(1).max(4_000),
});

export const workflowConflictFeedback = z.strictObject({
  checkpoint: workflowCheckpoint,
  requestId: id,
  reviewedContext: revisionRef,
  conflict: revisionRef,
  disposition: z.enum(["confirm", "dismiss"]),
  rationale: z.string().trim().min(1).max(4_000),
});

export const conflictFeedbackRecord = z.strictObject({
  context: revisionRef,
  conflict: revisionRef,
  configuration: revisionRef,
  ruleVersion: id,
  classification: z.enum(["intent_intent", "intent_implementation", "implementation_implementation", "claim_evidence"]),
  severity: z.enum(["blocking", "advisory"]),
  claim: revisionRef,
  conflictingClaim: revisionRef.optional(),
  evidence: revisionRef.optional(),
  sources: z.array(revisionRef),
  ranking: z
    .strictObject({
      sensitivity: conflictSensitivity,
      rankScore: z.int().min(0).max(100),
      scope: z.array(id),
      subject: revisionRef,
      relationshipPath: z.array(revisionRef),
    })
    .optional(),
  disposition: z.enum(["confirm", "dismiss", "resolve"]),
  rationale: z.string(),
});
export type ConflictFeedbackRecord = z.output<typeof conflictFeedbackRecord>;

export const workflowAnswer = z.strictObject({
  checkpoint: workflowCheckpoint,
  requestId: id,
  decision: z.enum(["approve", "changes_requested", "reject"]),
  outputs: runtimeOutputs.default({}),
  executableTicket: revisionRef.optional(),
  reviewedDraft: revisionRef.optional(),
  reviewedContext: revisionRef.optional(),
  rationale: z.string().trim().min(1).max(4_000).optional(),
  conflictResolution: workflowConflictResolution.optional(),
});

export const workflowCompletion = z.strictObject({
  runId: id,
  leaseId: id,
  requestId: id,
  result: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("success"),
      outputs: runtimeOutputs.default({}),
      verificationEvidence: id.optional(),
      deliveryArtifact: revisionRef.optional(),
      discovery: contextBundle.omit({ ref: true }).optional(),
    }),
    z.strictObject({
      kind: z.literal("failure"),
      code: z.enum(["executor_failed", "executor_timeout", "executor_unavailable", "effect_authorization_failed"]),
    }),
  ]),
});

export const workflowRunView = z.strictObject({
  id,
  projectId: id,
  actorId: id,
  workflow: revisionRef,
  configuration: revisionRef,
  policy: revisionRef,
  workItem: revisionRef,
  state: z.enum(["queued", "running", "waiting_human", "held", "succeeded", "failed", "cancelled"]),
  step: id,
  ordinal: z.int().positive(),
  version: z.int().positive(),
  attempt: z.int().nonnegative(),
});

export const workflowTimeline = z.strictObject({
  run: workflowRunView,
  events: z
    .array(
      z.strictObject({
        sequence: z.int().positive(),
        ordinal: z.int().positive(),
        version: z.int().positive(),
        type: id,
        actorId: id.nullable(),
        occurredAt: z.iso.datetime(),
        payload: z.record(z.string(), z.json()),
      }),
    )
    .max(100),
});
