import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import {
  claim,
  contextBundle,
  evidence,
  knowledgeConflict,
} from "../contracts/v0.ts";
import { visibleClaim, visibleEvidence } from "./knowledge-visibility.ts";

type Conflict = z.output<typeof contextBundle>["potentialConflicts"][number];

export function createKnowledgeConflictDetector(db: DatabaseSync) {
  const refutations = db.prepare(`
    SELECT a.document AS claim, evidence.document AS evidence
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
      AND json_extract(a.document, '$.epistemicStatus') IN ('confirmed', 'derived')
      AND json_extract(evidence.document, '$.relation') = 'refutes'
      AND ${visibleClaim} AND ${visibleEvidence}
    ORDER BY a.assertion_id, evidence.evidence_id
    LIMIT $limit
  `);

  const incompatible = db.prepare(`
    WITH applicable AS MATERIALIZED (
      SELECT a.assertion_id, a.subject_id, a.document,
        json_extract(a.document, '$.truthDomain') AS domain,
        json_extract(a.document, '$.comparison.key') AS fact_key,
        json_extract(a.document, '$.comparison.basis') AS basis,
        a.document -> '$.comparison.value' AS value
      FROM sdd_knowledge_assertions a
      WHERE a.project_id = $project AND a.kind = 'claim'
        AND a.subject_id IN (SELECT value FROM json_each($subjects))
        AND json_extract(a.document, '$.epistemicStatus') = 'confirmed'
        AND json_extract(a.document, '$.truthDomain') IN ('intent', 'implementation')
        AND json_type(a.document, '$.comparison') = 'object'
        AND a.revision = (
          SELECT max(newer.revision) FROM sdd_knowledge_assertions newer
          WHERE newer.project_id = a.project_id AND newer.assertion_id = a.assertion_id
        )
        AND ${visibleClaim}
    )
    SELECT first.document AS claim, second.document AS conflicting
    FROM applicable first
    JOIN applicable second ON first.subject_id = second.subject_id
      AND first.fact_key = second.fact_key AND first.basis = second.basis
      AND ((first.domain = second.domain AND first.assertion_id < second.assertion_id)
        OR (first.domain = 'implementation' AND second.domain = 'intent'))
      AND first.value <> second.value
    WHERE NOT EXISTS (
      SELECT value FROM json_each(first.document, '$.scope')
      EXCEPT SELECT value FROM json_each(second.document, '$.scope')
    ) AND NOT EXISTS (
      SELECT value FROM json_each(second.document, '$.scope')
      EXCEPT SELECT value FROM json_each(first.document, '$.scope')
    )
    ORDER BY first.assertion_id, second.assertion_id
    LIMIT $limit
  `);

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
      const classification =
        first.truthDomain !== second.truthDomain
          ? "intent_implementation"
          : first.truthDomain === "intent"
            ? "intent_intent"
            : "implementation_implementation";
      findings.push(
        entry(
          {
            kind: "incompatible_claim_values",
            severity: "blocking",
            status: "detected",
            classification,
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
