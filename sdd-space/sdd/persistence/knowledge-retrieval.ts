import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import {
  knowledgeEntity,
  type knowledgeLookupInput,
  knowledgeRetrievalInput,
  type knowledgeRetrievalResult,
} from "../contracts/knowledge.ts";
import { claim, evidence, id, sourceSnapshot } from "../contracts/v0.ts";
import { createKnowledgeConflictDetector } from "./knowledge-conflicts.ts";
import { createKnowledgeGraph } from "./knowledge-graph.ts";
import { entitySourcesAreVisible, sourceIsVisible, visibleClaim, visibleEvidence } from "./knowledge-visibility.ts";
import { readTransaction } from "./transaction.ts";

type Result = z.infer<typeof knowledgeRetrievalResult>;
const ranks = ["exact_id", "exact_title", "title_prefix", "full_text", "graph"] as const;
type Related = NonNullable<Result["matches"][number]["related"]>;

function relatedByObject(result: Result["graph"]) {
  const edges = new Map(result?.matches.map(({ relationship }) => [relationship.ref.id, relationship.epistemicStatus]));
  const related = new Map<string, { revision: number; detail: Related }>();
  const authority = { confirmed: 0, derived: 1, inferred: 2 };
  for (const { relationship, path } of result?.matches ?? []) {
    const trust = path.some(({ id }) => edges.get(id) === "inferred")
      ? "inferred"
      : path.some(({ id }) => edges.get(id) === "derived")
        ? "derived"
        : "confirmed";
    const required = trust !== "inferred" && ["constrained_by", "depends_on"].includes(relationship.predicate);
    const detail = {
      path,
      predicate: relationship.predicate,
      trust,
      required,
    } satisfies Related;
    const prior = related.get(relationship.object.id)?.detail;
    if (
      !prior ||
      (required && !prior.required) ||
      (required === prior.required && authority[trust] < authority[prior.trust])
    ) {
      related.set(relationship.object.id, {
        revision: relationship.object.revision,
        detail,
      });
    }
  }
  return related;
}

export function createKnowledgeRetrieval(db: DatabaseSync) {
  const graph = createKnowledgeGraph(db);
  const detectConflicts = createKnowledgeConflictDetector(db);
  const search = db.prepare(`
    WITH targets AS MATERIALIZED (
      SELECT key AS id,
        json_extract(value, '$.revision') AS revision,
        json_extract(value, '$.detail.required') AS required,
        json_extract(value, '$.detail.trust') AS trust,
        json_array_length(value, '$.detail.path') AS depth
      FROM json_each($related)
    ), candidates AS MATERIALIZED (
      SELECT kind, document_id, revision,
        CASE
          WHEN document_id = $query COLLATE NOCASE THEN 0
          WHEN title = $query COLLATE NOCASE THEN 1
          WHEN instr(lower(title), lower($query)) = 1 THEN 2
          ELSE 3
        END AS rank,
        CASE WHEN $any = 1 THEN (
          SELECT count(*) FROM json_each($terms) term
          WHERE instr(lower(coalesce(title, '') || ' ' || document_id || ' ' || coalesce(body, '')), term.value) > 0
        ) ELSE 0 END AS coverage,
        bm25(sdd_knowledge_fts) AS bm25_score,
        CASE WHEN instr(highlight(sdd_knowledge_fts, 3, char(1), char(2)), char(1)) > 0
          OR body IS NULL THEN snippet(sdd_knowledge_fts, 3, '', '', ' … ', 24)
          ELSE snippet(sdd_knowledge_fts, 4, '', '', ' … ', 24)
        END AS snippet
      FROM sdd_knowledge_fts
      WHERE sdd_knowledge_fts MATCH $match AND project_id = $project
        AND ($type IS NULL OR kind = $type)
        AND ($documentId IS NULL OR document_id = $documentId)
    ), visible AS (
      SELECT c.*, entity.document, entity.entity_id AS subject FROM candidates c
      CROSS JOIN sdd_knowledge_entity_revisions entity
        ON c.kind = 'entity' AND entity.project_id = $project
        AND entity.entity_id = c.document_id AND entity.revision = c.revision
      WHERE $truthDomain IS NULL AND ($entityKind IS NULL OR json_extract(entity.document, '$.kind') = $entityKind)
        AND ${entitySourcesAreVisible("entity", "$scopes")}
      UNION ALL
      SELECT c.*, a.document, a.subject_id AS subject FROM candidates c
      CROSS JOIN sdd_knowledge_assertions a ON c.kind = 'claim' AND a.project_id = $project
        AND a.assertion_id = c.document_id AND a.revision = c.revision
      WHERE $entityKind IS NULL AND ${visibleClaim}
      UNION ALL
      SELECT c.*, source.document, NULL AS subject FROM candidates c
      CROSS JOIN sdd_source_snapshots source ON c.kind = 'source' AND source.project_id = $project
        AND source.source_id = c.document_id AND source.revision = c.revision
      WHERE $entityKind IS NULL AND $truthDomain IS NULL AND ${sourceIsVisible("source", "$scopes")}
      UNION ALL
      SELECT c.*, evidence.document, a.subject_id AS subject FROM candidates c
      CROSS JOIN sdd_knowledge_evidence_refs evidence ON c.kind = 'evidence' AND evidence.project_id = $project
        AND evidence.evidence_id = c.document_id AND evidence.revision = c.revision
      JOIN sdd_knowledge_assertions a ON a.project_id = evidence.project_id
        AND a.assertion_id = evidence.claim_id AND a.revision = evidence.claim_revision
        AND a.content_hash = evidence.claim_hash
      WHERE $entityKind IS NULL AND ${visibleEvidence} AND ${visibleClaim}
        AND a.revision = (
          SELECT max(newer.revision) FROM sdd_knowledge_assertions newer
          WHERE newer.project_id = a.project_id AND newer.assertion_id = a.assertion_id
        )
      UNION ALL
      SELECT 'entity', entity.entity_id, entity.revision, 4, 0, 0,
        substr(coalesce(json_extract(entity.document, '$.description'), json_extract(entity.document, '$.name')), 1, 240),
        entity.document, entity.entity_id
      FROM targets
      CROSS JOIN sdd_knowledge_entity_revisions entity ON entity.project_id = $project
        AND entity.entity_id = targets.id AND entity.revision = targets.revision
      LEFT JOIN candidates c ON c.kind = 'entity' AND c.document_id = entity.entity_id
      WHERE c.document_id IS NULL AND $documentId IS NULL AND $truthDomain IS NULL
        AND ($type IS NULL OR $type = 'entity')
        AND ($entityKind IS NULL OR json_extract(entity.document, '$.kind') = $entityKind)
        AND ${entitySourcesAreVisible("entity", "$scopes")}
    )
    SELECT visible.kind, rank, snippet, document, subject FROM visible
    LEFT JOIN targets ON targets.id = visible.subject
    ORDER BY CASE WHEN visible.kind = 'entity' AND targets.required = 1 THEN 0 ELSE 1 END,
      rank, coverage DESC, bm25_score ASC,
      CASE targets.trust WHEN 'confirmed' THEN 0 WHEN 'derived' THEN 1 WHEN 'inferred' THEN 2 ELSE 3 END,
      targets.depth, visible.kind, document_id
    LIMIT $limit OFFSET $offset
  `);
  const staleClaimsQuery = db.prepare(`
    SELECT a.document FROM sdd_knowledge_assertions a
    WHERE a.project_id = $project AND a.kind = 'claim'
      AND a.lifecycle = 'active'
      AND a.revision = (
        SELECT max(other.revision) FROM sdd_knowledge_assertions other
        WHERE other.project_id = a.project_id AND other.assertion_id = a.assertion_id
      )
      AND NOT (${visibleClaim})
      AND json_extract(a.document, '$.freshness') = 'stale'
    ORDER BY a.assertion_id LIMIT 25
  `);
  const claimEvidence = db.prepare(`
    SELECT evidence.document FROM sdd_knowledge_evidence_refs evidence
    WHERE evidence.project_id = $project AND evidence.claim_id = $id
      AND evidence.claim_revision = $revision AND evidence.claim_hash = $hash
      AND ${visibleEvidence}
    ORDER BY evidence.evidence_id LIMIT 101
  `);

  function plan(
    projectId: string,
    input: z.input<typeof knowledgeRetrievalInput>,
    allowedScopes: readonly string[] = [],
    exactId?: string,
  ) {
    const project = id.parse(projectId);
    const request = knowledgeRetrievalInput.parse(input);
    const terms = [
      ...new Set(
        request.query
          .normalize("NFC")
          .toLowerCase()
          .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [],
      ),
    ].slice(0, 32);
    const projectToken = Buffer.from(project).toString("hex");
    const any = request.matchMode === "any";
    const match = terms.map((term) => `"${term}"*`).join(any ? " OR " : " AND ");
    const now = new Date().toISOString();
    const scopes = JSON.stringify(allowedScopes);
    const graphResult =
      request.graph &&
      graph.traverseSnapshot(project, {
        ...request.graph,
        scopes: [...allowedScopes],
        asOf: now,
      });
    const related = relatedByObject(graphResult);
    return {
      project,
      request,
      now,
      graphResult,
      related,
      scopes,
      hasCandidates: terms.length > 0 || related.size > 0,
      parameters: {
        $project: project,
        $query: request.query,
        $match: match
          ? `project_token : "${projectToken}" AND {document_id title body} : (${match})`
          : 'project_token : "none"',
        $related: JSON.stringify(Object.fromEntries(related)),
        $any: Number(any),
        $terms: JSON.stringify(terms),
        $type: request.recordType ?? null,
        $documentId: exactId ?? null,
        $entityKind: request.kind ?? null,
        $truthDomain: request.truthDomain ?? null,
        $scopes: scopes,
        $now: now,
        $limit: request.limit + 1,
        $offset: request.offset,
      },
    };
  }

  function inSnapshot(
    projectId: string,
    input: z.input<typeof knowledgeRetrievalInput>,
    allowedScopes: readonly string[] = [],
    exactId?: string,
  ): Result {
    const { project, request, now, graphResult, related, scopes, hasCandidates, parameters } = plan(
      projectId,
      input,
      allowedScopes,
      exactId,
    );
    let rows = hasCandidates ? search.all(parameters) : [];
    let relaxedMatch = false;
    const rawTerms =
      request.query
        .normalize("NFC")
        .toLowerCase()
        .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
    if (
      !exactId &&
      rows.length === 0 &&
      request.matchMode === "auto" &&
      request.offset === 0 &&
      /\s/.test(request.query.trim()) &&
      new Set(rawTerms).size > 1
    ) {
      const relaxed = plan(projectId, { ...input, matchMode: "any" }, allowedScopes, exactId);
      if (relaxed.hasCandidates) {
        rows = search.all(relaxed.parameters);
        if (rows.length > 0) relaxedMatch = true;
      }
    }
    const matches: Result["matches"] = rows.slice(0, request.limit).map((row) => {
      const value: unknown = JSON.parse(String(row.document));
      const rank = ranks[Number(row.rank)];
      const snippet = String(row.snippet);
      const neighbor = related.get(String(row.subject))?.detail;
      // Only graph entity requirements receive mandatory rank. A related claim or
      // evidence item keeps its own epistemic state and independent relevance.
      const explanation = neighbor && {
        related: {
          ...neighbor,
          required: row.kind === "entity" && neighbor.required,
        },
      };
      switch (row.kind) {
        case "entity":
          return {
            rank,
            snippet,
            ...explanation,
            record: {
              type: "entity",
              entity: knowledgeEntity.parse(value),
            },
          };
        case "source":
          return {
            rank,
            snippet,
            ...explanation,
            record: { type: "source", source: sourceSnapshot.parse(value) },
          };
        case "evidence":
          return {
            rank,
            snippet,
            ...explanation,
            subjectId: id.parse(row.subject),
            record: { type: "evidence", evidence: evidence.parse(value) },
          };
        case "claim": {
          const item = claim.parse(value);
          const links = claimEvidence.all({
            $project: project,
            $id: item.ref.id,
            $revision: item.ref.revision,
            $hash: item.ref.contentHash,
            $scopes: scopes,
          });
          return {
            rank,
            snippet,
            ...explanation,
            record: {
              type: "claim",
              claim: item,
              evidence: links.slice(0, 100).map((link) => evidence.parse(JSON.parse(String(link.document)))),
              evidenceTruncated: links.length > 100,
            },
          };
        }
        default:
          throw new Error("Unexpected knowledge index record");
      }
    });
    let conflictFields;
    if (request.graph) {
      const trustedPaths = new Map<string, Related["path"]>([[request.graph.start, []]]);
      for (const [id, { detail }] of related) {
        if (detail.trust !== "inferred") trustedPaths.set(id, detail.path);
      }
      const conflicts = detectConflicts(project, trustedPaths, now, 51, allowedScopes);
      conflictFields = {
        blockingConflicts: conflicts.slice(0, 50),
        conflictsTruncated: conflicts.length > 50,
      };
    }
    let staleWarnings: Result["staleWarnings"];
    if (!exactId && rawTerms.length > 0) {
      const termList = [...new Set(rawTerms)].slice(0, 8);
      const staleRows = staleClaimsQuery.all({
        $project: project,
        $scopes: scopes,
        $now: now,
        $truthDomain: request.truthDomain ?? null,
      }) as Array<{ document: string }>;
      const matchedStale = staleRows
        .map((row) => claim.parse(JSON.parse(String(row.document))))
        .filter((item) => termList.some((term) => item.statement.toLowerCase().includes(term)))
        .slice(0, 10)
        .map((item) => ({
          ref: item.ref,
          kind: "claim",
          name: item.subject.id,
          reason: `Stale claim excluded from primary results: ${item.statement.slice(0, 160)}`,
          freshness: "stale" as const,
        }));
      if (matchedStale.length) staleWarnings = matchedStale;
    }
    const next = request.offset + request.limit;
    return {
      nextOffset: rows.length > request.limit && next <= 10_000 ? next : null,
      ...(relaxedMatch && { relaxedMatch: true }),
      ...(staleWarnings && { staleWarnings }),
      matches,
      ...(graphResult && { graph: graphResult, ...conflictFields }),
    };
  }

  function retrieve(
    projectId: string,
    input: z.input<typeof knowledgeRetrievalInput>,
    allowedScopes: readonly string[] = [],
  ) {
    return readTransaction(db, () => inSnapshot(projectId, input, allowedScopes));
  }
  function lookup(project: string, input: z.output<typeof knowledgeLookupInput>) {
    const { recordType, ref } = input;
    const result = inSnapshot(project, { query: ref.id.slice(0, 240), recordType, limit: 1 }, [], ref.id);
    const match = result.matches[0];
    if (!match) return undefined;
    const { record } = match;
    const pins =
      record.type === "claim"
        ? record.claim.ref
        : record.type === "entity"
          ? record.entity.ref
          : record.type === "source"
            ? record.source.ref
            : record.evidence.ref;
    if (pins.revision !== ref.revision || pins.contentHash !== ref.contentHash) return undefined;
    return match;
  }

  function explain(project: string, input: z.input<typeof knowledgeRetrievalInput>) {
    return readTransaction(db, () => {
      const { parameters } = plan(project, input);
      return db
        .prepare(`EXPLAIN QUERY PLAN ${search.sourceSQL}`)
        .all(parameters)
        .map(({ detail }) => String(detail));
    });
  }

  return Object.assign(retrieve, { inSnapshot, lookup, explain });
}
