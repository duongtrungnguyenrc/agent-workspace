import { invariantMatrix } from "../application/invariants.ts";
import { createAdvisoryConflictRanker, createKnowledgeConflictDetector } from "./knowledge-conflicts.ts";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { contextBundle, revisionRef } from "../contracts/v0.ts";
import { claim } from "../contracts/v0.ts";
import { createProjectConfigStore } from "./project-config.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createKnowledgeGraph } from "./knowledge-graph.ts";
import { readTransaction } from "./transaction.ts";
import { visibleClaim } from "./knowledge-visibility.ts";
import { redactSensitiveValue } from "../../server/security/redaction.ts";

type Ref = z.infer<typeof revisionRef>;
type Discovery = Omit<z.infer<typeof contextBundle>, "ref" | "reanalysisInputs">;
const budget = 64 * 1024;
const outgoingPredicates = [
  "constrained_by",
  "depends_on",
  "touches",
  "implements",
  "derived_from",
  "relates_to",
  "child_of",
  "supersedes",
] as const;
const incomingPredicates = ["implements", "child_of", "constrained_by", "supersedes"] as const;

function same(first: Ref, second: Ref) {
  return first.id === second.id && first.revision === second.revision && first.contentHash === second.contentHash;
}

export function createContextDiscovery(db: DatabaseSync) {
  const configurations = createProjectConfigStore(db);
  const entities = createKnowledgeEntityStore(db);
  const graph = createKnowledgeGraph(db);
  const detectConflicts = createKnowledgeConflictDetector(db);
  const rankCandidates = createAdvisoryConflictRanker(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const decisions = db.prepare(`
    SELECT a.document, (${visibleClaim}) AS visible
    FROM sdd_knowledge_assertions a
    WHERE a.project_id = $project AND a.kind = 'claim'
      AND a.subject_id IN (SELECT value FROM json_each($decisions))
      AND a.lifecycle = 'active'
      AND a.document ->> '$.epistemicStatus' = 'confirmed'
      AND a.document ->> '$.truthDomain' = 'intent'
      AND json_array_length(a.document, '$.scope') = 0
      AND coalesce(julianday(a.document ->> '$.validFrom'), -1) <= julianday($now)
      AND coalesce(julianday(a.document ->> '$.validUntil'), 1e10) > julianday($now)
      AND a.revision = (
        SELECT max(other.revision) FROM sdd_knowledge_assertions other
        WHERE other.project_id = a.project_id AND other.assertion_id = a.assertion_id
      )
    ORDER BY a.assertion_id
    LIMIT $limit
  `);
  const confirmedEntityClaims = db.prepare(`
    SELECT a.document, (${visibleClaim}) AS visible
    FROM sdd_knowledge_assertions a
    WHERE a.project_id = $project AND a.kind = 'claim'
      AND a.subject_id IN (SELECT value FROM json_each($subjects))
      AND a.lifecycle = 'active'
      AND a.document ->> '$.epistemicStatus' = 'confirmed'
      AND json_array_length(a.document, '$.scope') = 0
      AND coalesce(julianday(a.document ->> '$.validFrom'), -1) <= julianday($now)
      AND coalesce(julianday(a.document ->> '$.validUntil'), 1e10) > julianday($now)
      AND a.revision = (
        SELECT max(other.revision) FROM sdd_knowledge_assertions other
        WHERE other.project_id = a.project_id AND other.assertion_id = a.assertion_id
      )
    ORDER BY a.assertion_id
    LIMIT $limit
  `);
  const constraints = db.prepare(`
    SELECT a.assertion_id FROM sdd_knowledge_assertions a
    WHERE a.project_id = ? AND a.subject_id IN (SELECT value FROM json_each(?))
      AND a.predicate IN ('constrained_by', 'depends_on') AND a.lifecycle = 'active'
      AND a.revision = (
        SELECT MAX(b.revision) FROM sdd_knowledge_assertions b
        WHERE b.project_id = a.project_id AND b.assertion_id = a.assertion_id
      )
      AND json_extract(a.document, '$.epistemicStatus') IN ('confirmed', 'derived')
      AND (json_extract(a.document, '$.validFrom') IS NULL OR julianday(json_extract(a.document, '$.validFrom')) <= julianday(?))
      AND (json_extract(a.document, '$.validUntil') IS NULL OR julianday(json_extract(a.document, '$.validUntil')) > julianday(?))
  `);

  function inSnapshot(
    projectId: string,
    workItem: Ref,
    configuration: Ref,
    asOf = new Date().toISOString(),
    restrictedLocator = (locator: string) => redactSensitiveValue(locator) !== locator,
  ): Discovery {
    const config = configurations.get(configuration);
    const item = entities.get(projectId, workItem.id);
    if (!config || config.ref.id !== projectId || item?.kind !== "work_item" || !same(item.ref, workItem)) {
      throw new Error("Context discovery requires the pinned project configuration and current Work Item");
    }
    const { maxDepth, maxResults, includeInferred } = config.manifest.retrieval;
    const { matches, truncated } = graph.traversePolicy(projectId, workItem.id, {
      asOf,
      maxDepth,
      maxNodes: Math.min(maxResults, 500),
      includeInferred,
      outgoingPredicates: [...outgoingPredicates],
      incomingPredicates: [...incomingPredicates],
    });
    const bundle: Discovery = {
      schemaVersion: 0,
      workItem,
      configuration,
      mandatory: [],
      relevant: [],
      historical: [],
      suggestions: [],
      potentialConflicts: [],
      missing: [],
      staleWarnings: [],
    };
    if (item.sources?.some((ref) => !provenance.isCurrentVisible(projectId, ref))) {
      bundle.missing.push("A pinned Work Item source is stale or restricted");
      bundle.staleWarnings?.push({
        ref: item.ref,
        kind: "work_item",
        reason: "A pinned Work Item source is stale or restricted",
        freshness: "stale",
      });
    }
    const seen = new Set<string>();
    const paths = new Map<string, Discovery["mandatory"][number]["relationshipPath"]>([[workItem.id, []]]);
    const inferred = new Set(
      matches
        .filter(({ relationship }) => relationship.epistemicStatus === "inferred")
        .map(({ relationship }) => relationship.ref.id),
    );
    const sorted = matches
      .map(({ relationship, path }) => {
        const isHistorical = relationship.predicate === "supersedes";
        const reason = isHistorical
          ? "historical"
          : relationship.predicate === "constrained_by"
            ? "constraint"
            : relationship.predicate === "depends_on"
              ? "dependency"
              : "relationship";
        const group = isHistorical
          ? "historical"
          : path.some(({ id }) => inferred.has(id))
            ? "suggestions"
            : reason === "relationship"
              ? "relevant"
              : "mandatory";
        return { relationship, path, reason, group } as const;
      })
      .sort((a, b) => Number(b.group === "mandatory") - Number(a.group === "mandatory"));

    for (const { relationship, path, group } of sorted) {
      if (group !== "suggestions" && group !== "historical") {
        if (!paths.has(relationship.object.id)) paths.set(relationship.object.id, path);
        if (!paths.has(relationship.subject.id)) paths.set(relationship.subject.id, path);
      }
    }
    const targetKinds = {
      repositories: [] as string[],
      modules: [] as string[],
    };
    const decisionIds: string[] = [];
    const claimSubjectIds: string[] = [];
    for (const target of paths.keys()) {
      const entity = entities.get(projectId, target);
      if (entity?.kind === "repository") targetKinds.repositories.push(entity.ref.id);
      if (entity?.kind === "module") targetKinds.modules.push(entity.ref.id);
      if (entity?.kind === "decision") decisionIds.push(entity.ref.id);
      else if (entity && ["requirement", "specification", "module", "api"].includes(entity.kind)) {
        claimSubjectIds.push(entity.ref.id);
      }
    }
    if (config.manifest.invariants.length) {
      const matrix = invariantMatrix(config.manifest, {
        workItem: workItem.id,
        ...targetKinds,
      });
      if (Buffer.byteLength(JSON.stringify(matrix)) > budget / 2) {
        bundle.missing.push("The invariant matrix exceeds the context byte budget");
      } else {
        bundle.invariantMatrix = matrix;
      }
      for (const entry of matrix) {
        if (!entry.knowledge) continue;
        const entity = entities.get(projectId, entry.knowledge.id);
        if (
          entity?.kind !== "invariant" ||
          !same(entity.ref, entry.knowledge) ||
          entity.sources?.some((ref) => !provenance.isCurrentVisible(projectId, ref))
        ) {
          delete entry.knowledge;
          if (entry.applicability !== "not_applicable")
            bundle.missing.push("A configured invariant points to unavailable knowledge");
        }
      }
    }
    let remaining = budget - Buffer.byteLength(JSON.stringify(bundle)) - 1024;
    const conflicts = detectConflicts(projectId, paths, asOf, maxResults + 1);
    for (const conflict of conflicts) {
      const bytes = Buffer.byteLength(JSON.stringify(conflict)) + 1;
      if (
        bundle.potentialConflicts.length === maxResults ||
        bytes > remaining ||
        conflict.citations.some(({ locator }) => restrictedLocator(locator))
      ) {
        bundle.missing.push("Conflict evidence is restricted or exceeds the retrieval bounds");
        break;
      }
      remaining -= bytes;
      bundle.potentialConflicts.push(conflict);
    }
    let decisionsCaptured = 0;
    for (const row of decisions.all({
      $project: projectId,
      $decisions: JSON.stringify(decisionIds),
      $now: asOf,
      $truthDomain: "intent",
      $scopes: "[]",
      $limit: maxResults + 1,
    })) {
      const decision = claim.parse(JSON.parse(String(row.document)));
      const subjectEntity = entities.get(projectId, decision.subject.id);
      const entry = {
        ref: decision.ref,
        citations: decision.provenance,
        relationshipPath: paths.get(decision.subject.id) ?? [],
        selectionReason: "decision" as const,
        summary: {
          kind: "decision",
          ...(subjectEntity?.name && { name: subjectEntity.name }),
          statement: decision.statement,
          epistemicStatus: decision.epistemicStatus,
          freshness: decision.freshness,
        },
      };
      const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (
        !row.visible ||
        remaining < bytes ||
        decisionsCaptured === maxResults ||
        entry.citations.some(({ locator }) => restrictedLocator(locator))
      ) {
        bundle.missing.push("A required decision is stale, restricted, or outside the retrieval bounds");
        if (!row.visible) {
          bundle.staleWarnings?.push({
            ref: decision.ref,
            kind: "decision",
            reason: "A required decision is stale or references a restricted source",
            freshness: "stale",
          });
        }
        break;
      }
      bundle.mandatory.push(entry);
      decisionsCaptured++;
      remaining -= bytes;
    }
    for (const row of claimSubjectIds.length
      ? confirmedEntityClaims.all({
          $project: projectId,
          $subjects: JSON.stringify(claimSubjectIds),
          $now: asOf,
          $scopes: "[]",
          $limit: maxResults,
        })
      : []) {
      const entityClaim = claim.parse(JSON.parse(String(row.document)));
      if (!row.visible || entityClaim.provenance.some(({ locator }) => restrictedLocator(locator))) continue;
      const subjectEntity = entities.get(projectId, entityClaim.subject.id);
      const entry = {
        ref: entityClaim.ref,
        citations: entityClaim.provenance,
        relationshipPath: paths.get(entityClaim.subject.id) ?? [],
        selectionReason: "claim" as const,
        summary: {
          kind: subjectEntity?.kind ?? "claim",
          ...(subjectEntity?.name && { name: subjectEntity.name }),
          statement: entityClaim.statement,
          epistemicStatus: entityClaim.epistemicStatus,
          freshness: entityClaim.freshness,
        },
      };
      const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (bytes > remaining) break;
      bundle.relevant.push(entry);
      remaining -= bytes;
    }
    for (const { relationship, path, reason, group } of sorted) {
      if (seen.has(relationship.ref.id)) continue;
      const citations = relationship.provenance;
      if (citations.some(({ locator }) => restrictedLocator(locator))) {
        if (group === "mandatory" && !bundle.missing.includes("Required context has a restricted citation")) {
          bundle.missing.push("Required context has a restricted citation");
        }
        continue;
      }
      const objectEntity = entities.get(projectId, relationship.object.id);
      const entry = {
        ref: relationship.ref,
        citations,
        relationshipPath: path,
        selectionReason: reason,
        summary: {
          kind: objectEntity?.kind ?? relationship.predicate,
          ...(objectEntity?.name && { name: objectEntity.name }),
          epistemicStatus: relationship.epistemicStatus,
          freshness: relationship.freshness,
        },
      };
      const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (bytes > remaining) {
        if (!bundle.missing.includes("Context exceeded the byte budget")) {
          bundle.missing.push("Context exceeded the byte budget");
        }
        continue;
      }
      seen.add(relationship.ref.id);
      bundle[group]?.push(entry);
      remaining -= bytes;
    }
    if (!bundle.staleWarnings?.length) delete bundle.staleWarnings;

    if (truncated) bundle.missing.push("Graph retrieval reached the configured result limit");
    if (
      constraints
        .all(projectId, JSON.stringify([...paths.keys()]), asOf, asOf)
        .some(({ assertion_id }) => !seen.has(String(assertion_id)))
    ) {
      bundle.missing.push("Required project context is stale, restricted, or outside the retrieval bounds");
    }
    return bundle;
  }
  return {
    inSnapshot,
    advisoryCandidates(projectId: string, workItem: Ref, configuration: Ref, asOf = new Date().toISOString()) {
      const config = configurations.get(configuration);
      const item = entities.get(projectId, workItem.id);
      if (
        !config?.manifest.conflictSensitivity ||
        config.ref.id !== projectId ||
        item?.kind !== "work_item" ||
        !same(item.ref, workItem) ||
        item.sources?.some((ref) => !provenance.isCurrentVisible(projectId, ref))
      )
        return [];
      const { maxDepth, maxResults } = config.manifest.retrieval;
      const { matches } = graph.traverseSnapshot(projectId, {
        start: workItem.id,
        asOf,
        depth: maxDepth,
        limit: maxResults,
        includeInferred: false,
        predicates: outgoingPredicates.filter((p) => p !== "supersedes"),
      });
      const paths = new Map<string, Ref[]>([[workItem.id, []]]);
      for (const { relationship, path } of matches) {
        if (!paths.has(relationship.object.id)) paths.set(relationship.object.id, path);
      }
      const candidates = rankCandidates(projectId, paths, asOf, config.manifest.conflictSensitivity);
      let remaining = budget;
      return candidates.filter((candidate) => {
        const serialized = JSON.stringify(candidate);
        const bytes = Buffer.byteLength(serialized) + 1;
        if (bytes > remaining || redactSensitiveValue(serialized) !== serialized) return false;
        remaining -= bytes;
        return true;
      });
    },
    compile(projectId: string, workItem: Ref, configuration: Ref) {
      return readTransaction(db, () => inSnapshot(projectId, workItem, configuration));
    },
  };
}
