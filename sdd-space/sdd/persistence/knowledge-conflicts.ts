import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import { claim, contextBundle, evidence, knowledgeConflict } from "../contracts/v0.ts";
import {
  conflictCandidate,
  type ConflictCandidate,
  type ConflictSensitivity,
} from "../contracts/conflict-candidates.ts";
import { visibleClaim, visibleEvidence } from "./knowledge-visibility.ts";

type Conflict = z.output<typeof contextBundle>["potentialConflicts"][number];

export const conflictRuleVersion = "deterministic-claims-v1";

function refutationQuery(db: DatabaseSync, advisory: boolean) {
  return db.prepare(`
    SELECT a.document AS claim, evidence.document AS evidence
      ${advisory ? ", CASE json_extract(a.document, '$.epistemicStatus') WHEN 'inferred' THEN 75 ELSE 60 END AS rank_score" : ""}
    FROM sdd_knowledge_assertions a
    JOIN sdd_knowledge_evidence_refs evidence ON evidence.project_id = a.project_id
      AND evidence.claim_id = a.assertion_id AND evidence.claim_revision = a.revision
      AND evidence.claim_hash = a.content_hash
    WHERE a.project_id = $project AND a.kind = 'claim'
      AND a.subject_id IN (SELECT value FROM json_each($subjects))
      AND a.revision = (
        SELECT max(other.revision) FROM sdd_knowledge_assertions other
        WHERE other.project_id = a.project_id AND other.assertion_id = a.assertion_id
      )
      AND json_extract(a.document, '$.epistemicStatus') IN (
        ${advisory ? "'inferred', 'unverified'" : "'confirmed', 'derived'"}
      )
      AND json_extract(evidence.document, '$.relation') = 'refutes'
      AND ${visibleClaim} AND ${visibleEvidence}
    ORDER BY ${advisory ? "rank_score DESC," : ""} a.assertion_id, evidence.evidence_id
    LIMIT $limit
  `);
}

function comparisonQuery(db: DatabaseSync, advisory: boolean) {
  return db.prepare(`
    WITH applicable AS MATERIALIZED (
      SELECT a.assertion_id, a.subject_id, a.document,
        json_extract(a.document, '$.truthDomain') AS domain,
        json_extract(a.document, '$.epistemicStatus') AS status,
        CASE json_extract(a.document, '$.epistemicStatus')
          WHEN 'confirmed' THEN 100 WHEN 'derived' THEN 90
          WHEN 'inferred' THEN 75 ELSE 60 END AS trust_score,
        json_extract(a.document, '$.comparison.key') AS fact_key,
        json_extract(a.document, '$.comparison.basis') AS basis,
        a.document -> '$.comparison.value' AS value
      FROM sdd_knowledge_assertions a
      WHERE a.project_id = $project AND a.kind = 'claim'
        AND a.subject_id IN (SELECT value FROM json_each($subjects))
        AND json_extract(a.document, '$.epistemicStatus') IN (
          ${advisory ? "'confirmed', 'derived', 'inferred', 'unverified'" : "'confirmed'"}
        )
        AND json_extract(a.document, '$.truthDomain') IN ('intent', 'implementation')
        AND json_type(a.document, '$.comparison') = 'object'
        AND a.revision = (
          SELECT max(newer.revision) FROM sdd_knowledge_assertions newer
          WHERE newer.project_id = a.project_id AND newer.assertion_id = a.assertion_id
        )
        AND ${visibleClaim}
    )
    SELECT first.document AS claim, second.document AS conflicting
      ${
        advisory
          ? `, min(first.trust_score, second.trust_score) -
        CASE WHEN first.status <> 'confirmed' AND second.status <> 'confirmed' THEN 10 ELSE 0 END AS rank_score`
          : ""
      }
    FROM applicable first
    JOIN applicable second ON first.subject_id = second.subject_id
      AND first.fact_key = second.fact_key AND first.basis = second.basis
      AND ((first.domain = second.domain AND first.assertion_id < second.assertion_id)
        OR (first.domain = 'implementation' AND second.domain = 'intent'))
      AND first.value <> second.value
    WHERE ${advisory ? "(first.status <> 'confirmed' OR second.status <> 'confirmed') AND" : ""} NOT EXISTS (
      SELECT value FROM json_each(first.document, '$.scope')
      EXCEPT SELECT value FROM json_each(second.document, '$.scope')
    ) AND NOT EXISTS (
      SELECT value FROM json_each(second.document, '$.scope')
      EXCEPT SELECT value FROM json_each(first.document, '$.scope')
    )
    ORDER BY ${advisory ? "rank_score DESC," : ""} first.assertion_id, second.assertion_id
    LIMIT $limit
  `);
}

function classification(first: z.output<typeof claim>, second: z.output<typeof claim>) {
  return first.truthDomain !== second.truthDomain
    ? "intent_implementation"
    : first.truthDomain === "intent"
      ? "intent_intent"
      : "implementation_implementation";
}

export function createKnowledgeConflictDetector(db: DatabaseSync) {
  const refutations = refutationQuery(db, false);
  const incompatible = comparisonQuery(db, false);

  return (
    project: string,
    paths: ReadonlyMap<string, Conflict["relationshipPath"]>,
    asOf: string,
    limit: number,
    scopes: readonly string[] = [],
  ) => {
    const parameters = {
      $project: project,
      $subjects: JSON.stringify([...paths.keys()]),
      $now: asOf,
      $scopes: JSON.stringify(scopes),
      $truthDomain: null,
      $limit: limit,
    };
    function entry(
      input: z.input<typeof knowledgeConflict>,
      citations: Conflict["citations"],
      subject: string,
    ): Conflict {
      const conflict = knowledgeConflict.parse(input);
      const hash = hashJson(conflict);
      return {
        ref: { id: `conflict-${hash}`, revision: 1, contentHash: hash },
        citations,
        relationshipPath: paths.get(subject) ?? [],
        conflict,
      };
    }
    const findings = refutations.all(parameters).map((row) => {
      const disputed = claim.parse(JSON.parse(String(row.claim)));
      const refutation = evidence.parse(JSON.parse(String(row.evidence)));
      return entry(
        {
          kind: "claim_refuted_by_evidence",
          severity: "blocking",
          status: "detected",
          claim: disputed.ref,
          evidence: refutation.ref,
        },
        [...disputed.provenance, refutation.provenance],
        disputed.subject.id,
      );
    });
    if (findings.length >= limit) return findings;
    for (const row of incompatible.all({
      ...parameters,
      $limit: limit - findings.length,
    })) {
      const first = claim.parse(JSON.parse(String(row.claim)));
      const second = claim.parse(JSON.parse(String(row.conflicting)));
      if (!first.comparison || !second.comparison) continue;
      findings.push(
        entry(
          {
            kind: "incompatible_claim_values",
            severity: "blocking",
            status: "detected",
            classification: classification(first, second),
            claim: first.ref,
            conflictingClaim: second.ref,
            key: first.comparison.key,
            basis: first.comparison.basis,
            value: first.comparison.value,
            conflictingValue: second.comparison.value,
          },
          [...first.provenance, ...second.provenance],
          first.subject.id,
        ),
      );
    }
    return findings;
  };
}

export const advisoryConflictRuleVersion = "advisory-claims-v1";

export function createAdvisoryConflictRanker(db: DatabaseSync) {
  const refutations = refutationQuery(db, true);
  const incompatible = comparisonQuery(db, true);
  return (
    project: string,
    paths: ReadonlyMap<string, Conflict["relationshipPath"]>,
    asOf: string,
    sensitivity: ConflictSensitivity,
    scopes: readonly string[] = [],
  ): ConflictCandidate[] => {
    const parameters = {
      $project: project,
      $subjects: JSON.stringify([...paths.keys()]),
      $now: asOf,
      $scopes: JSON.stringify(scopes),
      $truthDomain: null,
      $limit: sensitivity.maxCandidates,
    };
    function fields(first: z.output<typeof claim>, score: number) {
      return {
        ruleVersion: advisoryConflictRuleVersion,
        sensitivity,
        rankScore: score,
        subject: first.subject,
        claim: first.ref,
        claimStatus: first.epistemicStatus,
        scope: [...first.scope].sort(),
        relationshipPath: paths.get(first.subject.id) ?? [],
      };
    }
    function candidate(
      body:
        | Omit<Extract<ConflictCandidate, { kind: "claim_refuted_by_evidence" }>, "ref">
        | Omit<Extract<ConflictCandidate, { kind: "incompatible_claim_values" }>, "ref">,
    ) {
      const hash = hashJson(body);
      return conflictCandidate.parse({
        ...body,
        ref: { id: `candidate-${hash}`, revision: 1, contentHash: hash },
      });
    }
    const findings = refutations.all(parameters).map((row) => {
      const first = claim.parse(JSON.parse(String(row.claim)));
      const proof = evidence.parse(JSON.parse(String(row.evidence)));
      return candidate({
        ...fields(first, Number(row.rank_score)),
        kind: "claim_refuted_by_evidence",
        classification: "claim_evidence",
        evidence: proof.ref,
        citations: [...first.provenance, proof.provenance],
      });
    });
    for (const row of incompatible.all(parameters)) {
      const first = claim.parse(JSON.parse(String(row.claim)));
      const second = claim.parse(JSON.parse(String(row.conflicting)));
      if (!first.comparison || !second.comparison) continue;
      findings.push(
        candidate({
          ...fields(first, Number(row.rank_score)),
          kind: "incompatible_claim_values",
          classification: classification(first, second),
          conflictingClaim: second.ref,
          conflictingStatus: second.epistemicStatus,
          key: first.comparison.key,
          basis: first.comparison.basis,
          value: first.comparison.value,
          conflictingValue: second.comparison.value,
          citations: [...first.provenance, ...second.provenance],
        }),
      );
    }
    return findings
      .filter(({ rankScore }) => rankScore >= sensitivity.minimumScore)
      .sort((first, second) => second.rankScore - first.rankScore)
      .slice(0, sensitivity.maxCandidates);
  };
}
