import { z } from "zod";

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const revision = z.int().positive();
export const contentHash = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.iso.datetime({ offset: true });
const text = z.string().trim().min(1);

export const revisionRef = z.strictObject({ id, revision, contentHash });
export const pagination = z.strictObject({
  limit: z.int().min(1).max(100).default(25),
  cursor: text.optional(),
});
export const errorEnvelope = z.strictObject({
  code: z.enum(["invalid_input", "unauthenticated", "forbidden", "not_found", "conflict", "internal"]),
  message: text,
  details: z
    .array(
      z.strictObject({
        path: z.array(z.union([z.string(), z.int()])),
        message: text,
      }),
    )
    .optional(),
  correlationId: id,
});
export const eventEnvelope = z.strictObject({
  schemaVersion: z.literal(0),
  id,
  type: id,
  occurredAt: timestamp,
  correlationId: id,
  subject: revisionRef,
  payload: z.record(z.string(), z.json()),
});

export const sourceSnapshot = z.strictObject({
  schemaVersion: z.literal(0),
  ref: revisionRef,
  origin: z.enum(["issue_tracker", "repository", "mcp", "api", "skill", "document", "user"]),
  locator: text,
  provider: id.optional(),
  externalKey: text.optional(),
  title: text.optional(),
  upstreamRevision: text.optional(),
  fetchedAt: timestamp,
  permissionScope: z.array(id),
});

const citation = z.strictObject({ snapshot: revisionRef, locator: text });
const freshness = z.enum(["current", "stale", "restricted", "unknown"]);
const lifecycle = z.enum(["active", "superseded", "archived"]);
const truthDomain = z.enum(["intent", "implementation", "verification"]);
const epistemicStatus = z.enum(["confirmed", "derived", "inferred", "unverified", "rejected"]);

export const entity = z.strictObject({
  schemaVersion: z.literal(0),
  ref: revisionRef,
  kind: id,
  name: text,
});

const assertion = {
  schemaVersion: z.literal(0),
  ref: revisionRef,
  subject: revisionRef,
  truthDomain,
  epistemicStatus,
  lifecycle,
  freshness,
  scope: z.array(id),
  validFrom: timestamp.optional(),
  validUntil: timestamp.optional(),
  provenance: z.array(citation).min(1),
  supersedes: revisionRef.optional(),
};

export const comparisonValue = z.union([z.boolean(), z.number(), z.string().min(1).max(2_000)]);
export const claim = z.strictObject({
  ...assertion,
  statement: text,
  comparison: z
    .strictObject({
      key: id.max(160),
      basis: id.max(160),
      value: comparisonValue,
    })
    .optional(),
  resolutionRationale: text.max(4_000).optional(),
});
export const relationship = z.strictObject({
  ...assertion,
  predicate: id,
  object: revisionRef,
  origin: z.enum(["explicit", "source_derived", "rule_derived", "ai_inferred"]),
});

// Incoming inference cannot assign itself a confirmed or trusted status.
export const inferredClaimInput = claim
  .omit({
    epistemicStatus: true,
    lifecycle: true,
    freshness: true,
    resolutionRationale: true,
  })
  .strict();

export const evidence = z.strictObject({
  schemaVersion: z.literal(0),
  ref: revisionRef,
  claim: revisionRef,
  relation: z.enum(["supports", "refutes", "contextual"]),
  provenance: citation,
  observedAt: timestamp,
  freshness,
});

export const workItemInput = z.strictObject({
  title: text,
  description: text,
  sources: z.array(revisionRef).default([]),
});

export const sourceTicket = z.strictObject({
  schemaVersion: z.literal(0),
  kind: z.literal("source_ticket"),
  provider: id,
  externalKey: text,
  url: z.url(),
  snapshot: revisionRef,
});

export const agentTicket = z.strictObject({
  schemaVersion: z.literal(0),
  kind: z.literal("agent_ticket"),
  ref: revisionRef,
  workItem: revisionRef,
  solution: text,
  citations: z.array(citation),
  repositoryObservations: z.array(revisionRef),
  graphReferences: z.array(revisionRef),
  assumptions: z.array(text),
  conflicts: z.array(text),
  risks: z.array(text),
  acceptanceCriteria: z.array(text).min(1),
  verificationPlan: z.array(text).min(1),
  executionPlan: z.array(text).min(1),
});

// Describes a persisted result. Authorization and revision checks belong at promotion.
export const executableTicket = z.strictObject({
  schemaVersion: z.literal(0),
  kind: z.literal("executable_ticket"),
  ref: revisionRef,
  approvedAgentTicket: revisionRef,
  approverId: id,
  approvedAt: timestamp,
  policy: revisionRef,
  configuration: revisionRef,
});

export const refutingEvidenceConflict = z.strictObject({
  kind: z.literal("claim_refuted_by_evidence"),
  severity: z.literal("blocking"),
  status: z.literal("detected"),
  claim: revisionRef,
  evidence: revisionRef,
});

const incompatibleClaims = z.strictObject({
  kind: z.literal("incompatible_claim_values"),
  severity: z.literal("blocking"),
  status: z.literal("detected"),
  classification: z.enum(["intent_intent", "intent_implementation", "implementation_implementation"]),
  claim: revisionRef,
  conflictingClaim: revisionRef,
  key: id,
  basis: id,
  value: comparisonValue,
  conflictingValue: comparisonValue,
});
export const knowledgeConflict = z.discriminatedUnion("kind", [refutingEvidenceConflict, incompatibleClaims]);

const contextEntry = z.strictObject({
  ref: revisionRef,
  citations: z.array(citation).min(1),
  relationshipPath: z.array(revisionRef),
  selectionReason: z.enum(["constraint", "dependency", "relationship", "decision", "claim", "historical"]).optional(),
  summary: z
    .strictObject({
      kind: z.string().min(1).max(64),
      name: text.optional(),
      statement: text.optional(),
      epistemicStatus: epistemicStatus.optional(),
      freshness: freshness.optional(),
    })
    .optional(),
});

export const invariantComplianceEntry = z.strictObject({
  invariant: revisionRef,
  statement: text,
  severity: z.enum(["required", "advisory"]),
  owner: id.optional(),
  rationale: text.optional(),
  verificationMethod: id.optional(),
  waiverMaxHours: z.int().positive().optional(),
  knowledge: revisionRef.optional(),
  applicability: z.enum(["applicable", "undetermined", "not_applicable"]),
  reason: text,
  state: z.enum(["unknown", "not_applicable"]),
});

export const contextBundle = z.strictObject({
  schemaVersion: z.literal(0),
  ref: revisionRef,
  workItem: revisionRef,
  configuration: revisionRef.optional(),
  mandatory: z.array(contextEntry),
  relevant: z.array(contextEntry),
  historical: z.array(contextEntry),
  suggestions: z.array(contextEntry).optional(),
  potentialConflicts: z.array(contextEntry.extend({ conflict: knowledgeConflict.optional() })),
  missing: z.array(text),
  staleWarnings: z
    .array(
      z.strictObject({
        ref: revisionRef,
        kind: z.string().min(1).max(64),
        reason: text,
        freshness: z.literal("stale"),
      }),
    )
    .max(50)
    .optional(),
  invariantMatrix: z.array(invariantComplianceEntry).max(100).optional(),
  reanalysisInputs: z
    .discriminatedUnion("state", [
      z.strictObject({
        state: z.literal("archived"),
        format: z.int().positive(),
        asOf: timestamp,
        graphHash: contentHash,
      }),
      z.strictObject({ state: z.literal("capture_limit") }),
    ])
    .optional(),
});

export const contextSession = z.strictObject({
  schemaVersion: z.literal(0),
  id,
  bundle: revisionRef,
  runId: id,
  startedAt: timestamp,
});

const transition = z.strictObject({
  to: id,
  condition: text.max(512).optional(),
});
const stepControl = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("automatic") }),
  z.strictObject({
    kind: z.literal("human_review"),
    assignee: id.optional(),
    deadlineMs: z
      .int()
      .min(1_000)
      .max(30 * 24 * 60 * 60 * 1_000)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("effect"),
    capability: id,
    requiresApproval: id,
    idempotencyKey: id,
    evidence: z.array(id).min(1).max(20),
  }),
]);
export const workflowKnowledgeTool = z.enum([
  "space_search",
  "space_get",
  "space_neighbors",
  "space_brief",
  "space_rules_for",
  "artifact_get",
  "evidence_get",
]);

const step = z.strictObject({
  id,
  action: id,
  inputs: z.record(z.string(), z.json()).optional(),
  outputs: z.array(id).max(50).optional(),
  knowledgeTools: z.array(workflowKnowledgeTool).max(7).optional(),
  consumes: z
    .array(z.strictObject({ step: id, output: id }))
    .max(50)
    .optional(),
  control: stepControl.optional(),
  terminal: z.enum(["succeeded", "failed", "held"]).optional(),
  timeoutMs: z.int().min(1).max(3_600_000).optional(),
  retry: z
    .strictObject({
      attempts: z.int().min(1).max(10),
      delayMs: z.int().min(0).max(300_000),
    })
    .optional(),
  transitions: z.array(transition).max(20).default([]),
});

export const workflow = z
  .strictObject({
    schemaVersion: z.literal(0),
    id,
    revision,
    start: id,
    steps: z.array(step).min(1).max(128),
  })
  .superRefine((definition, ctx) => {
    const ids = new Set<string>();
    definition.steps.forEach((item, index) => {
      if (ids.has(item.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", index, "id"],
          message: "Duplicate step ID",
        });
      }
      ids.add(item.id);
    });
    if (!ids.has(definition.start)) {
      ctx.addIssue({
        code: "custom",
        path: ["start"],
        message: "Unknown start step",
      });
    }
    definition.steps.forEach((item, stepIndex) => {
      item.transitions.forEach((edge, index) => {
        if (!ids.has(edge.to)) {
          ctx.addIssue({
            code: "custom",
            path: ["steps", stepIndex, "transitions", index, "to"],
            message: "Unknown transition target",
          });
        }
      });
    });
  });

export const approveAgentTicketInput = z.strictObject({
  decision: z.literal("approve"),
  reviewed: revisionRef,
});
