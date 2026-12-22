import type { DatabaseSync } from "node:sqlite";
import { createKnowledgeEntityStore } from "../../../sdd/persistence/knowledge-entities.ts";
import { createKnowledgeGraph } from "../../../sdd/persistence/knowledge-graph.ts";
import { createKnowledgeProvenanceStore } from "../../../sdd/persistence/knowledge-provenance.ts";
import {
  findCandidateKnowledgeEntities,
  findVerifiedSourceMatches,
  listExplicitLinksForTickets,
} from "../../persistence/ticket-knowledge-links.ts";
import type { KnowledgeContextPayload } from "../ticket-brief.ts";
import type { TicketForBrief } from "./collectors.ts";

function tableExists(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

export function collectKnowledgeContext(
  db: DatabaseSync,
  ticket: TicketForBrief,
  ancestorIds: number[],
): KnowledgeContextPayload {
  const empty: KnowledgeContextPayload = {
    linked_projects: [],
    confirmed: [],
    inferred: [],
    stale_warnings: [],
    candidate_links: [],
  };
  if (!tableExists(db, "sdd_knowledge_entities") || !tableExists(db, "sdd_knowledge_entity_revisions")) {
    return empty;
  }

  const entities = createKnowledgeEntityStore(db);
  const graph = createKnowledgeGraph(db);
  const provenance = createKnowledgeProvenanceStore(db);

  const explicit = listExplicitLinksForTickets(db, [ticket.id, ...ancestorIds]);
  const sourceMatches = findVerifiedSourceMatches(db, ticket);

  const seeds = new Map<string, { project_id: string; entity_id: string; source_link: string }>();
  for (const link of explicit) {
    const key = `${link.project_id}:${link.entity_id}`;
    if (!seeds.has(key)) {
      seeds.set(key, {
        project_id: link.project_id,
        entity_id: link.entity_id,
        source_link:
          link.ticket_id === ticket.id ? `explicit:${link.link_type}` : `ancestor_explicit:SDD-${link.ticket_id}`,
      });
    }
  }
  for (const match of sourceMatches) {
    const key = `${match.project_id}:${match.entity_id}`;
    if (!seeds.has(key)) {
      seeds.set(key, {
        project_id: match.project_id,
        entity_id: match.entity_id,
        source_link: match.match_reason,
      });
    }
  }

  const linkedProjects = new Set<string>();
  const confirmed: KnowledgeContextPayload["confirmed"] = [];
  const inferred: KnowledgeContextPayload["inferred"] = [];
  const staleWarnings: KnowledgeContextPayload["stale_warnings"] = [];
  const seenRefs = new Set<string>();
  const excludeKeys = new Set<string>();

  const now = new Date().toISOString();
  const claimQuery = db.prepare(`
    SELECT a.document, a.lifecycle
    FROM sdd_knowledge_assertions a
    WHERE a.project_id = ? AND a.kind = 'claim' AND a.subject_id = ?
      AND a.lifecycle = 'active'
      AND a.revision = (
        SELECT MAX(other.revision) FROM sdd_knowledge_assertions other
        WHERE other.project_id = a.project_id AND other.assertion_id = a.assertion_id
      )
    ORDER BY a.assertion_id
    LIMIT 20
  `);

  for (const seed of seeds.values()) {
    linkedProjects.add(seed.project_id);
    const seedKey = `${seed.project_id}:${seed.entity_id}`;
    excludeKeys.add(seedKey);

    const entity = entities.get(seed.project_id, seed.entity_id);
    if (!entity) continue;

    const entitySourcesStale = Boolean(
      entity.sources?.some((ref) => !provenance.isCurrentVisible(seed.project_id, ref)),
    );
    if (entitySourcesStale) {
      staleWarnings.push({
        project_id: seed.project_id,
        ref: entity.ref,
        kind: entity.kind,
        name: entity.name,
        reason: "A pinned source snapshot on this linked entity is stale or restricted",
        freshness: "stale",
      });
    }

    const reachable = new Map<string, string>([[seed.entity_id, seed.source_link]]);
    const traversal = graph.traverseSnapshot(seed.project_id, {
      start: seed.entity_id,
      predicates: ["constrained_by", "depends_on", "implements", "relates_to", "touches"],
      depth: 2,
      limit: 30,
      includeInferred: true,
      direction: "both",
      asOf: now,
    });
    for (const { relationship } of traversal.matches) {
      for (const targetId of [relationship.subject.id, relationship.object.id]) {
        if (!reachable.has(targetId)) {
          reachable.set(targetId, `${relationship.epistemicStatus}:${relationship.predicate}`);
          excludeKeys.add(`${seed.project_id}:${targetId}`);
        }
      }
    }

    for (const [entityId, linkOrigin] of reachable) {
      const target = entities.get(seed.project_id, entityId);
      if (!target) continue;
      const targetStale = Boolean(target.sources?.some((ref) => !provenance.isCurrentVisible(seed.project_id, ref)));
      if (targetStale && entityId !== seed.entity_id) {
        staleWarnings.push({
          project_id: seed.project_id,
          ref: target.ref,
          kind: target.kind,
          name: target.name,
          reason: "A pinned source snapshot on this related entity is stale or restricted",
          freshness: "stale",
        });
      }
      if (!seenRefs.has(`entity:${seed.project_id}:${target.ref.id}`)) {
        seenRefs.add(`entity:${seed.project_id}:${target.ref.id}`);
        const isInferredLink = linkOrigin.startsWith("inferred:");
        if (isInferredLink) {
          inferred.push({
            project_id: seed.project_id,
            ref: target.ref,
            kind: target.kind,
            name: target.name,
            statement: target.description,
            epistemicStatus: "inferred",
            freshness: targetStale ? "stale" : "current",
            source_link: linkOrigin,
          });
        } else {
          confirmed.push({
            project_id: seed.project_id,
            ref: target.ref,
            kind: target.kind,
            name: target.name,
            statement: target.description,
            epistemicStatus: "confirmed",
            freshness: targetStale ? "stale" : "current",
            source_link: linkOrigin,
            provenance: [],
          });
        }
      }

      if (!tableExists(db, "sdd_knowledge_assertions")) continue;
      for (const row of claimQuery.all(seed.project_id, entityId) as Array<{ document: string }>) {
        try {
          const claimDoc = JSON.parse(row.document) as {
            ref: { id: string; revision: number; contentHash: string };
            statement: string;
            epistemicStatus: string;
            freshness: string;
            scope: string[];
            provenance: Array<{ locator: string; snapshot: { id: string; revision: number; contentHash: string } }>;
          };
          if (claimDoc.scope?.length) continue;
          const claimKey = `claim:${seed.project_id}:${claimDoc.ref.id}`;
          if (seenRefs.has(claimKey)) continue;
          seenRefs.add(claimKey);
          const staleClaim =
            claimDoc.freshness !== "current" ||
            claimDoc.provenance.some((cite) => !provenance.isCurrentVisible(seed.project_id, cite.snapshot));
          if (staleClaim) {
            staleWarnings.push({
              project_id: seed.project_id,
              ref: claimDoc.ref,
              kind: "claim",
              name: target.name,
              reason: `Claim "${claimDoc.statement}" references a stale or restricted source snapshot`,
              freshness: "stale",
            });
            continue;
          }
          if (claimDoc.epistemicStatus === "confirmed" || claimDoc.epistemicStatus === "derived") {
            confirmed.push({
              project_id: seed.project_id,
              ref: claimDoc.ref,
              kind: "claim",
              name: target.name,
              statement: claimDoc.statement,
              epistemicStatus: claimDoc.epistemicStatus,
              freshness: "current",
              source_link: linkOrigin,
              provenance: claimDoc.provenance,
            });
          } else if (claimDoc.epistemicStatus === "inferred" || claimDoc.epistemicStatus === "unverified") {
            inferred.push({
              project_id: seed.project_id,
              ref: claimDoc.ref,
              kind: "claim",
              name: target.name,
              statement: claimDoc.statement,
              epistemicStatus: claimDoc.epistemicStatus,
              freshness: "current",
              source_link: linkOrigin,
            });
          }
        } catch {
          /* Ignore unreadable claim document. */
        }
      }
    }
  }

  const candidateLinks = findCandidateKnowledgeEntities(db, ticket, excludeKeys, 5);
  return {
    linked_projects: [...linkedProjects],
    confirmed,
    inferred,
    stale_warnings: staleWarnings,
    candidate_links: candidateLinks,
  };
}
