import { z } from "zod";
import { claim, comparisonValue, id, revisionRef } from "./v0.ts";

export const conflictSensitivity = z.strictObject({
  minimumScore: z.int().min(0).max(100),
  maxCandidates: z.int().min(1).max(20),
});

const candidateFields = {
  ref: revisionRef,
  ruleVersion: id,
  sensitivity: conflictSensitivity,
  rankScore: z.int().min(0).max(100),
  subject: revisionRef,
  claim: revisionRef,
  claimStatus: claim.shape.epistemicStatus,
  scope: z.array(id),
  citations: claim.shape.provenance,
  relationshipPath: z.array(revisionRef),
};

export const conflictCandidate = z.discriminatedUnion("kind", [
  z.strictObject({
    ...candidateFields,
    kind: z.literal("incompatible_claim_values"),
    classification: z.enum(["intent_intent", "intent_implementation", "implementation_implementation"]),
    conflictingClaim: revisionRef,
    conflictingStatus: claim.shape.epistemicStatus,
    key: id,
    basis: id,
    value: comparisonValue,
    conflictingValue: comparisonValue,
  }),
  z.strictObject({
    ...candidateFields,
    kind: z.literal("claim_refuted_by_evidence"),
    classification: z.literal("claim_evidence"),
    evidence: revisionRef,
  }),
]);

export type ConflictCandidate = z.output<typeof conflictCandidate>;
export type ConflictSensitivity = z.output<typeof conflictSensitivity>;
export const conflictCandidateReview = z.strictObject({
  sensitivity: conflictSensitivity,
  candidates: z.array(conflictCandidate).max(20),
});
