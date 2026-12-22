import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  graphRequest,
  knowledgeEntity,
  knowledgeGraphResult,
  knowledgePredicate,
  knowledgeRelationship,
} from "../contracts/knowledge.ts";
import { id } from "../contracts/v0.ts";
import { entitySourcesAreVisible, sourceIsVisible } from "./knowledge-visibility.ts";
import { readTransaction } from "./transaction.ts";

type Link = z.infer<typeof knowledgeRelationship>;
type Predicate = z.infer<typeof knowledgePredicate>;

export interface TraversalPolicy {
  outgoingPredicates: Predicate[];
  incomingPredicates: Predicate[];
  maxDepth: number;
  maxNodes: number;
  includeInferred: boolean;
  scopes?: string[];
  asOf?: string;
}

export function createKnowledgeGraph(db: DatabaseSync) {
  const root = db.prepare(
    `SELECT e.document FROM sdd_knowledge_entity_revisions e
    WHERE e.project_id = $project AND e.entity_id = $start
      AND e.revision = (
        SELECT MAX(newer.revision) FROM sdd_knowledge_entity_revisions newer
        WHERE newer.project_id = e.project_id AND newer.entity_id = e.entity_id
      )
      AND ${entitySourcesAreVisible("e", "$scopes")}`,
  );
  const visibleNodes = db.prepare(`
    SELECT e.document FROM sdd_knowledge_entity_revisions e
    WHERE e.project_id = $project AND NOT EXISTS (
      SELECT 1 FROM sdd_knowledge_entity_revisions newer
      WHERE newer.project_id = e.project_id AND newer.entity_id = e.entity_id AND newer.revision > e.revision
    )
    AND ${entitySourcesAreVisible("e", "'[]'")}
    ORDER BY e.entity_id
  `);
  function edgesFor(endpoint: string) {
    return db.prepare(`
    SELECT a.document FROM sdd_knowledge_assertions a
    WHERE a.project_id = $project AND a.kind = 'relationship'
      AND (${endpoint})
      AND a.assertion_id NOT IN (SELECT value FROM json_each($seen))
      AND a.predicate IN (SELECT value FROM json_each($predicates))
      AND a.lifecycle = 'active'
      AND json_extract(a.document, '$.freshness') = 'current'
      AND (json_extract(a.document, '$.epistemicStatus') = 'confirmed'
        OR json_extract(a.document, '$.epistemicStatus') = 'derived'
        OR ($includeInferred = 1 AND json_extract(a.document, '$.epistemicStatus') = 'inferred'))
      AND (json_extract(a.document, '$.validFrom') IS NULL
        OR julianday(json_extract(a.document, '$.validFrom')) <= julianday($time))
      AND (json_extract(a.document, '$.validUntil') IS NULL
        OR julianday(json_extract(a.document, '$.validUntil')) > julianday($time))
      AND NOT EXISTS (
        SELECT 1 FROM json_each(a.document, '$.scope') required
        WHERE required.value NOT IN (SELECT value FROM json_each($scopes))
      )
      AND a.revision = (
        SELECT MAX(b.revision) FROM sdd_knowledge_assertions b
        WHERE b.project_id = a.project_id AND b.assertion_id = a.assertion_id
      )
      AND a.subject_revision = (
        SELECT MAX(e.revision) FROM sdd_knowledge_entity_revisions e
        WHERE e.project_id = a.project_id AND e.entity_id = a.subject_id
      )
      AND a.object_revision = (
        SELECT MAX(e.revision) FROM sdd_knowledge_entity_revisions e
        WHERE e.project_id = a.project_id AND e.entity_id = a.object_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM sdd_knowledge_citations c
        JOIN sdd_source_snapshots s ON s.project_id = c.project_id
          AND s.source_id = c.source_id AND s.revision = c.source_revision
          AND s.content_hash = c.source_hash
        WHERE c.project_id = a.project_id AND c.assertion_id = a.assertion_id
          AND c.assertion_revision = a.revision
          AND NOT (${sourceIsVisible("s", "$scopes")})
      )
      AND EXISTS (
        SELECT 1 FROM sdd_knowledge_entity_revisions object
        WHERE object.project_id = a.project_id AND object.entity_id = a.object_id
          AND object.revision = a.object_revision
          AND ${entitySourcesAreVisible("object", "$scopes")}
      )
      AND EXISTS (
        SELECT 1 FROM sdd_knowledge_entity_revisions subject
        WHERE subject.project_id = a.project_id AND subject.entity_id = a.subject_id
          AND subject.revision = a.subject_revision
          AND ${entitySourcesAreVisible("subject", "$scopes")}
      )
    ORDER BY a.predicate, a.object_id, a.assertion_id
    LIMIT $limit
    `);
  }
  const edges = {
    outgoing: edgesFor("a.subject_id = $node"),
    incoming: edgesFor("a.object_id = $node"),
    both: edgesFor("a.subject_id = $node OR a.object_id = $node"),
  };

  const allEdges = edgesFor("1 = 1");

  function traverse(project: string, request: z.output<typeof graphRequest>) {
    const predicates = JSON.stringify(request.predicates);
    const scopes = JSON.stringify(request.scopes);
    const time = request.asOf ?? new Date().toISOString();

    const matches: Array<{ relationship: Link; path: Link["ref"][] }> = [];
    if (!root.get({ $project: project, $start: request.start, $scopes: scopes })) return { matches, truncated: false };
    const seen = new Set<string>();
    const visited = new Set([request.start]);
    const queue: Array<{ entityId: string; path: Link["ref"][] }> = [{ entityId: request.start, path: [] }];

    for (const { entityId, path } of queue) {
      if (path.length >= request.depth) continue;
      const candidates = edges[request.direction].iterate({
        $project: project,
        $node: entityId,
        $seen: JSON.stringify([...seen]),
        $predicates: predicates,
        $includeInferred: Number(request.includeInferred),
        $time: time,
        $scopes: scopes,
        $limit: request.limit - matches.length + 1,
      });
      for (const { document } of candidates) {
        if (matches.length === request.limit) return { matches, truncated: true };
        const relationship = knowledgeRelationship.parse(JSON.parse(String(document)));
        seen.add(relationship.ref.id);
        const next = [...path, relationship.ref];
        matches.push({ relationship, path: next });
        const neighbor = relationship.subject.id === entityId ? relationship.object.id : relationship.subject.id;
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push({ entityId: neighbor, path: next });
        }
      }
    }
    return { matches, truncated: false };
  }
  function traverseSnapshot(projectId: string, input: z.input<typeof graphRequest>) {
    const project = id.parse(projectId);
    const parsed = graphRequest.parse(input);
    const request = {
      ...parsed,
      asOf: parsed.asOf ?? new Date().toISOString(),
    };
    const trusted = traverse(project, { ...request, includeInferred: false });
    function withNodes(result: z.output<typeof knowledgeGraphResult>) {
      if (!request.includeNodes) return result;
      const ids = new Set([request.start]);
      for (const { relationship } of result.matches) {
        ids.add(relationship.subject.id);
        ids.add(relationship.object.id);
      }
      const nodes = [...ids].flatMap((entityId) => {
        const row = root.get({ $project: project, $start: entityId, $scopes: JSON.stringify(request.scopes) });
        if (!row) return [];
        const { schemaVersion, ref, name, kind } = knowledgeEntity.parse(JSON.parse(String(row.document)));
        return [{ schemaVersion, ref, name, kind }];
      });
      return { ...result, nodes };
    }
    if (!request.includeInferred || trusted.truncated) return withNodes(trusted);
    const expanded = traverse(project, request);
    const seen = new Set(trusted.matches.map(({ relationship }) => relationship.ref.id));
    const combined = [
      ...trusted.matches,
      ...expanded.matches.filter(({ relationship }) => !seen.has(relationship.ref.id)),
    ];
    return withNodes({
      matches: combined.slice(0, request.limit),
      truncated: expanded.truncated || combined.length > request.limit,
    });
  }

  function traversePolicy(projectId: string, start: string, policy: TraversalPolicy) {
    const project = id.parse(projectId);
    const scopes = JSON.stringify(policy.scopes ?? []);
    const time = policy.asOf ?? new Date().toISOString();
    const outPreds = JSON.stringify(policy.outgoingPredicates);
    const inPreds = JSON.stringify(policy.incomingPredicates);
    const maxNodes = Math.max(1, Math.min(500, policy.maxNodes));
    const maxDepth = Math.max(1, Math.min(10, policy.maxDepth));

    const matches: Array<{ relationship: Link; path: Link["ref"][]; direction: "outgoing" | "incoming" }> = [];
    if (!root.get({ $project: project, $start: start, $scopes: scopes })) {
      return { matches, truncated: false };
    }
    const seen = new Set<string>();
    const visited = new Set<string>([start]);
    const queue: Array<{ entityId: string; path: Link["ref"][] }> = [{ entityId: start, path: [] }];
    let truncated = false;

    const visitDirection = (
      entityId: string,
      path: Link["ref"][],
      dir: "outgoing" | "incoming",
      predicatesJson: string,
    ) => {
      if (dir === "outgoing" && !policy.outgoingPredicates.length) return;
      if (dir === "incoming" && !policy.incomingPredicates.length) return;
      const limit = Math.max(1, maxNodes - matches.length + 1);
      const candidates = edges[dir].iterate({
        $project: project,
        $node: entityId,
        $seen: JSON.stringify([...seen]),
        $predicates: predicatesJson,
        $includeInferred: Number(policy.includeInferred),
        $time: time,
        $scopes: scopes,
        $limit: limit,
      });
      for (const { document } of candidates) {
        if (matches.length >= maxNodes) {
          truncated = true;
          return;
        }
        const relationship = knowledgeRelationship.parse(JSON.parse(String(document)));
        if (seen.has(relationship.ref.id)) continue;
        seen.add(relationship.ref.id);
        const next = [...path, relationship.ref];
        matches.push({ relationship, path: next, direction: dir });
        const neighbor = relationship.subject.id === entityId ? relationship.object.id : relationship.subject.id;
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push({ entityId: neighbor, path: next });
        }
      }
    };

    for (const { entityId, path } of queue) {
      if (path.length >= maxDepth || truncated) continue;
      visitDirection(entityId, path, "outgoing", outPreds);
      if (!truncated) visitDirection(entityId, path, "incoming", inPreds);
    }
    return { matches, truncated };
  }

  return {
    traversePolicy,
    overview(projectId: string) {
      const project = id.parse(projectId);
      return readTransaction(db, () => ({
        nodes: visibleNodes
          .all({ $project: project })
          .map(({ document }) => knowledgeEntity.parse(JSON.parse(String(document)))),
        relationships: allEdges
          .all({
            $project: project,
            $seen: "[]",
            $scopes: "[]",
            $predicates: JSON.stringify(knowledgePredicate.options),
            $time: new Date().toISOString(),
            $includeInferred: 1,
            $limit: -1,
          })
          .map(({ document }) => knowledgeRelationship.parse(JSON.parse(String(document)))),
      }));
    },
    traverseSnapshot,
    traverse(projectId: string, input: z.input<typeof graphRequest>) {
      return readTransaction(db, () => traverseSnapshot(projectId, input));
    },
  };
}
