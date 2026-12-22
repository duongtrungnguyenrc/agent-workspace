import { z } from "zod";
import { claim, contextBundle, entity, evidence, id, relationship, revisionRef, sourceSnapshot } from "./v0.ts";

export const entityKind = z.enum([
  "work_item",
  "source_ticket",
  "source_artifact",
  "agent_ticket",
  "executable_ticket",
  "requirement",
  "decision",
  "invariant",
  "specification",
  "repository",
  "module",
  "component",
  "api",
  "dependency",
  "evidence",
]);

export const knowledgeEntity = entity.extend({
  kind: entityKind,
  description: z.string().trim().min(1).max(20_000).optional(),
  sources: z.array(revisionRef).max(100).optional(),
});
export const knowledgePredicate = z.enum([
  "derived_from",
  "relates_to",
  "implements",
  "depends_on",
  "constrained_by",
  "supersedes",
  "touches",
  "child_of",
]);
export const knowledgeRelationship = relationship.extend({
  predicate: knowledgePredicate,
});

export const graphRequest = z.strictObject({
  start: id,
  predicates: z.array(knowledgePredicate).min(1),
  scopes: z.array(id).default([]),
  depth: z.int().min(1).max(10).default(2),
  limit: z.int().min(1).max(500).default(100),
  includeInferred: z.boolean().default(false),
  direction: z.enum(["outgoing", "incoming", "both"]).default("outgoing"),
  includeNodes: z.boolean().default(false),
  asOf: z.iso.datetime({ offset: true }).optional(),
});

export const knowledgeSearchInput = z.strictObject({
  query: z.string().trim().min(1).max(240),
  kind: entityKind.optional(),
  limit: z.int().min(1).max(100).default(25),
});
export const knowledgeSearchQuery = knowledgeSearchInput.extend({
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).optional(),
});

export const localGraphInput = graphRequest.omit({ scopes: true });

export const knowledgeSearchResult = z.array(knowledgeEntity.omit({ description: true, sources: true })).max(100);
export const knowledgeOverviewResult = z.strictObject({
  nodes: knowledgeEntity.array(),
  relationships: knowledgeRelationship.array(),
});
export const knowledgeGraphResult = z.strictObject({
  truncated: z.boolean(),
  nodes: knowledgeSearchResult.element.array().max(1001).optional(),
  matches: z
    .array(
      z.strictObject({
        relationship: knowledgeRelationship,
        path: z.array(revisionRef).min(1).max(10),
      }),
    )
    .max(500),
});

export const knowledgeRecordType = z.enum(["entity", "claim", "source", "evidence"]);
export const knowledgeLookupInput = z.strictObject({
  recordType: knowledgeRecordType,
  ref: revisionRef,
});

export const knowledgeRetrievalInput = knowledgeSearchInput.extend({
  recordType: knowledgeRecordType.optional(),
  matchMode: z.enum(["all", "any", "auto"]).default("all"),
  truthDomain: claim.shape.truthDomain.optional(),
  offset: z.int().nonnegative().max(10_000).default(0),
  graph: localGraphInput.omit({ asOf: true, direction: true, includeNodes: true }).optional(),
});

export const knowledgeRetrievalResult = z.strictObject({
  nextOffset: z.int().nonnegative().nullable(),
  relaxedMatch: z.boolean().optional(),
  truncated: z.boolean().optional(),
  staleWarnings: z
    .array(
      z.strictObject({
        ref: revisionRef,
        kind: z.string().min(1).max(64),
        name: z.string().optional(),
        reason: z.string(),
        freshness: z.literal("stale"),
      }),
    )
    .max(25)
    .optional(),
  graph: knowledgeGraphResult.optional(),
  blockingConflicts: contextBundle.shape.potentialConflicts.max(50).optional(),
  conflictsTruncated: z.boolean().optional(),
  matches: z
    .array(
      z.strictObject({
        rank: z.enum(["exact_id", "exact_title", "title_prefix", "full_text", "graph"]),
        related: z
          .strictObject({
            path: z.array(revisionRef).min(1).max(10),
            predicate: knowledgePredicate,
            trust: z.enum(["confirmed", "derived", "inferred"]),
            required: z.boolean(),
          })
          .optional(),
        snippet: z.string(),
        subjectId: id.optional(),
        record: z.discriminatedUnion("type", [
          z.strictObject({
            type: z.literal("entity"),
            entity: knowledgeEntity,
          }),
          z.strictObject({
            type: z.literal("claim"),
            claim,
            evidence: z.array(evidence).max(100),
            evidenceTruncated: z.boolean(),
          }),
          z.strictObject({ type: z.literal("source"), source: sourceSnapshot }),
          z.strictObject({ type: z.literal("evidence"), evidence }),
        ]),
      }),
    )
    .max(100),
});

export const confirmKnowledgeClaim = z.strictObject({
  id,
  reviewed: revisionRef.optional(),
  proposal: claim.omit({
    ref: true,
    supersedes: true,
    resolutionRationale: true,
    epistemicStatus: true,
    lifecycle: true,
    freshness: true,
    scope: true,
  }),
});

export const confirmDecisionLink = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("link"),
    id,
    reviewed: revisionRef.optional(),
    subject: revisionRef,
    decision: revisionRef,
    provenance: knowledgeRelationship.shape.provenance.max(30),
  }),
  z.strictObject({
    operation: z.literal("archive"),
    reviewed: revisionRef,
  }),
]);

export const proposeKnowledgeClaim = z.strictObject({
  id: id.optional(),
  subject: revisionRef,
  statement: z.string().trim().min(1).max(4_000),
  truthDomain: claim.shape.truthDomain,
  comparison: claim.shape.comparison,
  provenance: claim.shape.provenance.max(30),
  ticketId: z.int().positive().optional(),
  commitHash: z.string().trim().min(7).max(64).optional(),
});

export const proposeKnowledgeLink = z.strictObject({
  id: id.optional(),
  subject: revisionRef,
  object: revisionRef,
  predicate: knowledgePredicate,
  truthDomain: relationship.shape.truthDomain,
  provenance: knowledgeRelationship.shape.provenance.max(30),
  ticketId: z.int().positive().optional(),
  commitHash: z.string().trim().min(7).max(64).optional(),
});

export const knowledgeProposalItem = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("claim"),
    claim,
  }),
  z.strictObject({
    kind: z.literal("relationship"),
    relationship: knowledgeRelationship,
  }),
]);

export const knowledgeProposalList = z.strictObject({
  proposals: z.array(knowledgeProposalItem).max(200),
});

export const resolveKnowledgeProposal = z.strictObject({
  reviewed: revisionRef,
  decision: z.enum(["confirm", "reject"]),
});
