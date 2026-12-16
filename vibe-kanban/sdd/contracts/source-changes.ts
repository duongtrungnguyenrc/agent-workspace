import { z } from "zod";
import { claim, id, revisionRef } from "./v0.ts";

export const contextChangeImpact = z.strictObject({
  kind: z.literal("context"),
  runId: id,
  workItem: revisionRef,
  context: revisionRef,
  configuration: revisionRef.optional(),
  affected: revisionRef,
  relationshipPath: z.array(revisionRef).max(10),
});

export const sourceChangeImpact = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("entity"),
    ref: revisionRef,
    entityKind: z.enum(["work_item", "decision", "invariant"]),
    assertion: revisionRef.optional(),
    pinnedSource: revisionRef,
  }),
  contextChangeImpact.extend({
    pinnedSource: revisionRef,
  }),
]);

export const sourceChange = z.strictObject({
  id,
  before: revisionRef,
  after: revisionRef,
  detectedAt: z.iso.datetime(),
  reviewer: id.optional(),
  impacts: z.array(sourceChangeImpact).max(100),
  impactsTruncated: z.boolean(),
});

export const decisionChange = sourceChange.omit({ impacts: true }).extend({
  kind: z.literal("decision"),
  subject: revisionRef,
  impacts: z.array(contextChangeImpact).max(100),
});

export const decisionLinkChange = decisionChange.extend({
  kind: z.literal("decision_link"),
  subject: revisionRef,
  decision: revisionRef,
  before: revisionRef.optional(),
  lifecycle: z.enum(["active", "superseded", "archived"]),
});

export const sourceChangeDecision = z.strictObject({
  after: revisionRef,
  decision: z.enum(["reviewed", "dismissed"]),
  rationale: z.string().trim().min(1).max(4_000),
});

const reviewFields = {
  canReview: z.boolean(),
  resolution: sourceChangeDecision
    .extend({
      reviewer: id,
      reviewedAt: z.iso.datetime(),
    })
    .optional(),
};
export const sourceChangeReview = z.union([
  sourceChange.extend(reviewFields),
  decisionChange.extend({
    ...reviewFields,
    previousDecision: claim.shape.statement,
    replacementDecision: claim.shape.statement,
  }),
  decisionLinkChange.extend(reviewFields),
]);

export const sourceChangePage = z.strictObject({
  changes: z.array(sourceChangeReview).max(50),
  hasMore: z.boolean(),
});

export const sourceChangeFilter = z.enum([
  "all",
  "reviewable",
  "open",
  "resolved",
]);
export const sourceChangeAttention = z.strictObject({
  pending: z.int().nonnegative(),
});
