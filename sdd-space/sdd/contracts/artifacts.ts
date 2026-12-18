import { z } from "zod";
import { contentHash, id, revisionRef } from "./v0.ts";
import { verificationCheckResult } from "./verification.ts";
import { tddCycle } from "./tdd-cycle.ts";

export const artifactInput = z.strictObject({
  id,
  kind: z.enum([
    "source_snapshot",
    "context_bundle",
    "agent_ticket",
    "executable_ticket",
    "execution_log",
    "test_report",
    "diff",
    "git_delivery",
  ]),
  mediaType: z.enum(["application/json", "text/plain", "text/x-diff", "application/octet-stream"]),
  runId: id,
  step: z.int().positive(),
  source: revisionRef.optional(),
});

const gitCommit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

export const verificationBinding = z.strictObject({
  repository: id,
  commit: gitCommit,
  baseCommit: gitCommit.optional(),
  diffHash: contentHash,
  contextBundle: revisionRef,
  executable: revisionRef.optional(),
  environment: id,
});

export const evidenceInput = z.strictObject({
  id,
  artifact: revisionRef,
  binding: verificationBinding,
  method: id,
  result: z.enum(["passed", "failed", "inconclusive"]),
  trust: z.enum(["agent_reported", "trusted_executor"]),
  invariantChecks: z
    .array(
      z.strictObject({
        invariant: revisionRef,
        method: id,
        result: z.enum(["passed", "failed", "inconclusive"]),
      }),
    )
    .max(100)
    .optional(),
});

export const artifactRecord = artifactInput.extend({
  ref: revisionRef,
  producer: id,
  leaseId: id.optional(),
  size: z.int().nonnegative(),
  createdAt: z.iso.datetime(),
});
export const evidenceRecord = evidenceInput.extend({
  producer: id,
  leaseId: id.optional(),
  workflow: revisionRef,
  configuration: revisionRef,
  observedAt: z.iso.datetime(),
});
export const localVerificationReport = z.strictObject({
  schemaVersion: z.literal(0),
  evidenceId: id,
  executor: id,
  runId: id,
  step: z.int().positive(),
  configuration: revisionRef,
  binding: verificationBinding,
  result: evidenceInput.shape.result,
  checks: z.array(verificationCheckResult).min(1).max(16),
  invariantChecks: evidenceInput.shape.invariantChecks,
  tddCycles: z
    .array(
      tddCycle.safeExtend({
        check: id,
        valid: z.literal(true),
        snapshots: z
          .array(z.strictObject({ baseCommit: gitCommit, commit: gitCommit, diffHash: contentHash }))
          .length(3),
      }),
    )
    .max(16)
    .optional(),
});

export const implementationLink = z.strictObject({
  implementation: id,
  intent: revisionRef,
});
export const implementationLinks = z
  .array(implementationLink)
  .max(100)
  .refine(
    (items) =>
      new Set(
        items.map(({ implementation, intent }) =>
          JSON.stringify([implementation, intent.id, intent.revision, intent.contentHash]),
        ),
      ).size === items.length,
    "Implementation associations must be unique",
  );

export const localDeliveryInput = z.strictObject({
  repository: id,
  commit: gitCommit,
  verificationEvidence: id,
  implementations: implementationLinks.default([]),
});

export const localGitDelivery = z.strictObject({
  schemaVersion: z.literal(0),
  runId: id,
  workItem: revisionRef,
  configuration: revisionRef,
  verificationEvidence: id,
  binding: verificationBinding.extend({
    baseCommit: gitCommit,
    executable: revisionRef,
  }),
  branch: z.string().min(1).max(1024).nullable(),
  paths: z.array(z.string().min(1)).max(500),
  implementations: implementationLinks.optional(),
});

export const localDeliveryRecord = z.strictObject({
  artifact: revisionRef,
  delivery: localGitDelivery,
  graph: z
    .strictObject({
      source: revisionRef,
      touches: z.array(revisionRef).max(101),
      implements: z.array(revisionRef).max(100).optional(),
    })
    .optional(),
});
export type LocalDeliveryRecord = z.output<typeof localDeliveryRecord>;
export const inspectEvidenceInput = z.strictObject({
  id,
  binding: verificationBinding,
  workflow: revisionRef,
  configuration: revisionRef,
});
