import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { redactSensitiveValue } from "../../server/gateway/security.ts";
import { hashJson } from "../application/content-hash.ts";
import { humanMay, projectRole } from "../application/project-authority.ts";
import {
  decisionChange,
  decisionLinkChange,
  contextChangeImpact,
  sourceChange,
  sourceChangeDecision,
  sourceChangeImpact,
  type sourceChangeFilter,
  sourceChangeReview,
} from "../contracts/source-changes.ts";
import { contextBundle, id, revisionRef } from "../contracts/v0.ts";
import { knowledgeEntity } from "../contracts/knowledge.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createKnowledgeAssertionStore } from "./knowledge-assertions.ts";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { createProjectConfigStore } from "./project-config.ts";
import { sourceIsPublicHistory } from "./knowledge-visibility.ts";
import { readTransaction, writeTransaction } from "./transaction.ts";

export const sourceChangeSchema = `
  CREATE TABLE sdd_source_changes (
    project_id TEXT NOT NULL,
    id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    before_revision INTEGER NOT NULL,
    before_hash TEXT NOT NULL,
    after_revision INTEGER NOT NULL,
    after_hash TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, source_id, after_revision),
    FOREIGN KEY (project_id, source_id, before_revision, before_hash)
      REFERENCES sdd_source_snapshots(project_id, source_id, revision, content_hash),
    FOREIGN KEY (project_id, source_id, after_revision, after_hash)
      REFERENCES sdd_source_snapshots(project_id, source_id, revision, content_hash)
  ) STRICT;
  CREATE INDEX sdd_source_changes_detected ON sdd_source_changes(project_id, detected_at, id);
  CREATE TABLE sdd_source_change_reviews (
    project_id TEXT NOT NULL,
    change_id TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, change_id),
    FOREIGN KEY (project_id, change_id) REFERENCES sdd_source_changes(project_id, id)
  ) STRICT;
`;

type Ref = z.output<typeof revisionRef>;
type Impact = z.output<typeof sourceChangeImpact>;
type Change = z.output<typeof sourceChange>;
type ContextImpact = z.output<typeof contextChangeImpact>;
const resolutionSchema =
  sourceChangeReview.options[0].shape.resolution.unwrap();
const impactLimit = 100;
const pageSize = 50;
const reviewerRoles = JSON.stringify(
  projectRole.options.filter((role) => humanMay(role, "knowledge.confirm")),
);

function decode<T>(schema: z.ZodType<T>, value: unknown) {
  return schema.parse(JSON.parse(String(value)));
}

function bundleEntries(bundle: z.output<typeof contextBundle>) {
  return [
    ...bundle.mandatory,
    ...bundle.relevant,
    ...bundle.historical,
    ...(bundle.suggestions ?? []),
    ...bundle.potentialConflicts,
  ];
}

export function createSourceChanges(db: DatabaseSync) {
  const provenance = createKnowledgeProvenanceStore(db);
  const entities = createKnowledgeEntityStore(db);
  const assertions = createKnowledgeAssertionStore(db);
  const authority = createLocalProjectAuthority(db);
  const configurations = createProjectConfigStore(db);
  const direct = db.prepare(`
    SELECT entity.document, ref.value AS source_ref
    FROM sdd_knowledge_entity_revisions entity
    JOIN sdd_knowledge_entities item USING (project_id, entity_id)
    JOIN json_each(entity.document, '$.sources') ref
    WHERE entity.project_id = ? AND item.kind IN ('work_item', 'decision', 'invariant')
      AND json_extract(ref.value, '$.id') = ? AND json_extract(ref.value, '$.revision') < ?
      AND entity.revision = (SELECT max(revision) FROM sdd_knowledge_entity_revisions newer
        WHERE newer.project_id = entity.project_id AND newer.entity_id = entity.entity_id)
    ORDER BY entity.entity_id, ref.key LIMIT 101
  `);
  const citations = db.prepare(`
    SELECT subject.document, a.assertion_id, a.revision, a.content_hash,
           citation.source_id, citation.source_revision, citation.source_hash
    FROM sdd_knowledge_citations citation
    JOIN sdd_knowledge_assertions a ON a.project_id = citation.project_id
      AND a.assertion_id = citation.assertion_id AND a.revision = citation.assertion_revision
    JOIN sdd_knowledge_entity_revisions subject ON subject.project_id = a.project_id
      AND subject.entity_id = a.subject_id AND subject.revision = a.subject_revision
      AND subject.content_hash = a.subject_hash
    WHERE citation.project_id = ? AND citation.source_id = ? AND citation.source_revision < ?
      AND json_extract(subject.document, '$.kind') IN ('work_item', 'decision', 'invariant')
      AND a.lifecycle = 'active' AND json_array_length(a.document, '$.scope') = 0
      AND a.revision = (SELECT max(revision) FROM sdd_knowledge_assertions newer
        WHERE newer.project_id = a.project_id AND newer.assertion_id = a.assertion_id)
      AND subject.revision = (SELECT max(revision) FROM sdd_knowledge_entity_revisions newer
        WHERE newer.project_id = subject.project_id AND newer.entity_id = subject.entity_id)
    ORDER BY a.assertion_id, citation.ordinal LIMIT 101
  `);
  const contexts = db.prepare(`
    SELECT run.id AS run_id, session.bundle, work.document AS work_item
    FROM sdd_workflow_runs run
    JOIN sdd_workflow_context_sessions session ON session.run_id = run.id
    JOIN sdd_knowledge_entity_revisions work ON work.project_id = run.project_id
      AND work.entity_id = session.bundle ->> '$.workItem.id'
      AND work.revision = session.bundle ->> '$.workItem.revision'
      AND work.content_hash = session.bundle ->> '$.workItem.contentHash'
    WHERE run.project_id = $project AND session.ordinal = (
      SELECT max(newer.ordinal) FROM sdd_workflow_context_sessions newer WHERE newer.run_id = run.id
    )
      AND (
        EXISTS (
          SELECT 1 FROM json_tree(session.bundle) ref
          WHERE ref.key = 'snapshot' AND ref.type = 'object'
            AND ref.value ->> '$.id' = $source
            AND ref.value ->> '$.revision' < $revision
        ) OR EXISTS (
          SELECT 1 FROM json_each(work.document, '$.sources') ref
          WHERE ref.value ->> '$.id' = $source AND ref.value ->> '$.revision' < $revision
        )
      )
    ORDER BY run.updated_at DESC, run.id LIMIT 101
  `);
  const contextByRef = db.prepare(`
    SELECT session.bundle FROM sdd_workflow_context_sessions session
    JOIN sdd_workflow_runs run ON run.id = session.run_id
    WHERE run.project_id = ? AND run.id = ?
      AND json_extract(session.bundle, '$.ref.id') = ?
      AND json_extract(session.bundle, '$.ref.revision') = ?
      AND json_extract(session.bundle, '$.ref.contentHash') = ?
  `);
  const insert = db.prepare(`
    INSERT INTO sdd_source_changes (project_id, id, source_id, before_revision, before_hash,
      after_revision, after_hash, detected_at, document)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const publicSourceChanges = `
    SELECT change.project_id, change.id, change.detected_at, 'source' AS kind,
           change.document, review.document AS resolution
    FROM sdd_source_changes change
    JOIN sdd_source_snapshots before ON before.project_id = change.project_id
      AND before.source_id = change.source_id AND before.revision = change.before_revision AND before.content_hash = change.before_hash
    JOIN sdd_source_snapshots after ON after.project_id = change.project_id
      AND after.source_id = change.source_id AND after.revision = change.after_revision AND after.content_hash = change.after_hash
    LEFT JOIN sdd_source_change_reviews review ON review.project_id = change.project_id AND review.change_id = change.id
    WHERE change.project_id = $project AND ${sourceIsPublicHistory("before")} AND ${sourceIsPublicHistory("after")}
  `;
  const assertionChanges = (kind: "decision" | "decision_link") => `
    SELECT change.*, '${kind}' AS kind, review.document AS resolution
    FROM sdd_${kind}_changes change
    LEFT JOIN sdd_${kind}_change_reviews review ON review.project_id = change.project_id AND review.change_id = change.id
    WHERE change.project_id = $project
  `;
  const publicDecisionChanges = `
    SELECT change.project_id, change.id, change.detected_at, change.kind,
           change.document, change.resolution
    FROM (${assertionChanges("decision")} UNION ALL ${assertionChanges("decision_link")}) change
    WHERE change.project_id = $project
      AND NOT EXISTS (
        SELECT 1 FROM sdd_knowledge_assertions claim
        JOIN sdd_knowledge_entity_revisions entity
          ON entity.project_id = claim.project_id AND entity.entity_id = claim.subject_id
          AND entity.revision = claim.subject_revision AND entity.content_hash = claim.subject_hash
        LEFT JOIN sdd_knowledge_entity_revisions object
          ON object.project_id = claim.project_id AND object.entity_id = claim.object_id
          AND object.revision = claim.object_revision AND object.content_hash = claim.object_hash
        WHERE claim.project_id = change.project_id AND claim.assertion_id = change.assertion_id
          AND claim.revision IN (change.before_revision, change.after_revision)
          AND (
            json_array_length(claim.document, '$.scope') > 0
            OR claim.document ->> '$.freshness' = 'restricted'
            OR EXISTS (
              SELECT 1 FROM (
                SELECT ref.value AS pin FROM json_each(entity.document, '$.sources') ref
                UNION ALL
                SELECT ref.value AS pin FROM json_each(object.document, '$.sources') ref
                UNION ALL
                SELECT cite.value -> '$.snapshot' FROM json_each(claim.document, '$.provenance') cite
              ) refs
              WHERE NOT EXISTS (
                SELECT 1 FROM sdd_source_snapshots source
                WHERE source.project_id = claim.project_id
                  AND source.source_id = refs.pin ->> '$.id'
                  AND source.revision = refs.pin ->> '$.revision'
                  AND source.content_hash = refs.pin ->> '$.contentHash'
                  AND ${sourceIsPublicHistory("source")}
              )
            )
          )
      )
      AND EXISTS (
        SELECT 1 FROM sdd_knowledge_assertions latest
        WHERE latest.project_id = change.project_id AND latest.assertion_id = change.assertion_id
          AND json_array_length(latest.document, '$.scope') = 0
          AND latest.document ->> '$.freshness' <> 'restricted'
          AND latest.revision = (
            SELECT max(revision) FROM sdd_knowledge_assertions newer
            WHERE newer.project_id = latest.project_id AND newer.assertion_id = latest.assertion_id
          )
      )
  `;
  const publicChanges = `(${publicSourceChanges} UNION ALL ${publicDecisionChanges})`;
  const reviewable = `
    resolution IS NULL AND $canReview = 1 AND (
      document ->> '$.reviewer' = $actor OR NOT EXISTS (
        SELECT 1 FROM sdd_project_memberships membership
        JOIN sdd_local_actors reviewer ON reviewer.id = membership.actor_id
        WHERE membership.project_id = $project
          AND membership.actor_id = pending.document ->> '$.reviewer'
          AND reviewer.disabled_at IS NULL AND reviewer.kind = 'human'
          AND membership.role IN (SELECT value FROM json_each($reviewerRoles))
      )
    )
  `;
  const list = db.prepare(
    `SELECT * FROM ${publicChanges} pending
    WHERE CASE $filter
      WHEN 'reviewable' THEN (${reviewable})
      WHEN 'open' THEN resolution IS NULL
      WHEN 'resolved' THEN resolution IS NOT NULL
      ELSE 1
    END
    ORDER BY detected_at DESC, id LIMIT 51 OFFSET $offset`,
  );
  const attention = db.prepare(
    `SELECT count(*) AS pending FROM ${publicChanges} pending WHERE ${reviewable}`,
  );
  const inspect = db.prepare(`SELECT * FROM ${publicChanges} WHERE id = $id`);
  const recordReview = db.prepare(
    "INSERT INTO sdd_source_change_reviews VALUES (?, ?, ?)",
  );
  const recordDecisionReview = db.prepare(
    "INSERT INTO sdd_decision_change_reviews VALUES (?, ?, ?)",
  );
  const recordDecisionLinkReview = db.prepare(
    "INSERT INTO sdd_decision_link_change_reviews VALUES (?, ?, ?)",
  );

  function findImpacts(project: string, after: Ref) {
    const byEntity = new Map<string, Impact>();
    const byContext: Impact[] = [];
    const rows = direct.all(project, after.id, after.revision);
    const linked = citations.all(project, after.id, after.revision);
    const sessions = contexts.all({
      $project: project,
      $source: after.id,
      $revision: after.revision,
    });
    for (const row of rows) {
      const entity = decode(knowledgeEntity, row.document);
      const pinnedSource = decode(revisionRef, row.source_ref);
      byEntity.set(
        entity.ref.id,
        sourceChangeImpact.parse({
          kind: "entity",
          ref: entity.ref,
          entityKind: entity.kind,
          pinnedSource,
        }),
      );
    }
    for (const row of linked) {
      const entity = decode(knowledgeEntity, row.document);
      if (byEntity.has(entity.ref.id)) continue;
      byEntity.set(
        entity.ref.id,
        sourceChangeImpact.parse({
          kind: "entity",
          ref: entity.ref,
          entityKind: entity.kind,
          assertion: {
            id: row.assertion_id,
            revision: row.revision,
            contentHash: row.content_hash,
          },
          pinnedSource: {
            id: row.source_id,
            revision: row.source_revision,
            contentHash: row.source_hash,
          },
        }),
      );
    }
    for (const row of sessions) {
      const bundle = decode(contextBundle, row.bundle);
      const replaces = (ref: Ref) =>
        ref.id === after.id && ref.revision < after.revision;
      const relationship = bundleEntries(bundle).find((entry) =>
        entry.citations.some(({ snapshot }) => replaces(snapshot)),
      );
      const item = decode(knowledgeEntity, row.work_item);
      const pinnedSource =
        relationship?.citations.find(({ snapshot }) => replaces(snapshot))
          ?.snapshot ?? item.sources?.find(replaces);
      if (!pinnedSource) continue;
      byContext.push({
        kind: "context",
        runId: String(row.run_id),
        workItem: bundle.workItem,
        context: bundle.ref,
        configuration: bundle.configuration,
        affected: relationship?.ref ?? bundle.workItem,
        pinnedSource,
        relationshipPath: relationship?.relationshipPath ?? [],
      });
    }
    const impacts = [...byEntity.values(), ...byContext];
    return {
      impacts: impacts.slice(0, impactLimit),
      impactsTruncated: [
        rows.length,
        linked.length,
        sessions.length,
        impacts.length,
      ].some((count) => count > impactLimit),
    };
  }

  function entityIsPublic(project: string, ref: Ref) {
    const entity = entities.getRevision(project, ref);
    return (
      !!entity &&
      (entity.sources ?? []).every((source) =>
        provenance.isPublicHistory(project, source),
      )
    );
  }

  function assertionIsPublic(project: string, ref: Ref) {
    const assertion = assertions.getRevision(project, ref);
    const current = assertions.getCurrent(project, ref.id);
    return (
      !!assertion &&
      !assertion.scope.length &&
      assertion.freshness !== "restricted" &&
      !!current &&
      !current.scope.length &&
      current.freshness !== "restricted" &&
      entityIsPublic(project, assertion.subject) &&
      (!("object" in assertion) || entityIsPublic(project, assertion.object)) &&
      assertion.provenance.every(({ snapshot }) =>
        provenance.isPublicHistory(project, snapshot),
      )
    );
  }

  function impactIsPublic(project: string, impact: Impact) {
    if (!provenance.isPublicHistory(project, impact.pinnedSource)) return false;
    if (impact.kind === "entity") {
      if (!entityIsPublic(project, impact.ref)) return false;
      if (!impact.assertion) return true;
      return assertionIsPublic(project, impact.assertion);
    }
    return contextIsPublic(project, impact);
  }

  function contextIsPublic(project: string, impact: ContextImpact) {
    if (!entityIsPublic(project, impact.workItem)) return false;
    const { id, revision, contentHash } = impact.context;
    const row = contextByRef.get(
      project,
      impact.runId,
      id,
      revision,
      contentHash,
    );
    return (
      !!row &&
      impact.relationshipPath.every((ref) => assertionIsPublic(project, ref)) &&
      bundleEntries(decode(contextBundle, row.bundle)).every(({ citations }) =>
        citations.every(({ snapshot }) =>
          provenance.isPublicHistory(project, snapshot),
        ),
      )
    );
  }

  function mayReview(project: string, actor: string, assignment?: string) {
    return (
      !!authority.authorize(actor, project, "knowledge.confirm") &&
      (!assignment ||
        assignment === actor ||
        !authority.authorize(assignment, project, "knowledge.confirm"))
    );
  }

  function queueParameters(project: string, actor: string) {
    return {
      $project: project,
      $actor: actor,
      $canReview: Number(mayReview(project, actor)),
      $reviewerRoles: reviewerRoles,
    };
  }

  function view(
    project: string,
    actor: string,
    row: { kind?: unknown; document?: unknown; resolution?: unknown },
  ) {
    const item =
      row.kind === "decision"
        ? decode(decisionChange, row.document)
        : row.kind === "decision_link"
          ? decode(decisionLinkChange, row.document)
          : decode(sourceChange, row.document);
    const items =
      "kind" in item
        ? item.impacts.filter((impact) => contextIsPublic(project, impact))
        : item.impacts.filter((impact) => impactIsPublic(project, impact));
    let decision;
    if ("kind" in item && item.kind === "decision") {
      const before = assertions.getRevision(project, item.before);
      const after = assertions.getRevision(project, item.after);
      if (!(before && "statement" in before && after && "statement" in after))
        throw new Error("Decision change is missing its pinned claims");
      decision = {
        previousDecision: redactSensitiveValue(before.statement),
        replacementDecision: redactSensitiveValue(after.statement),
      };
    }
    return sourceChangeReview.parse({
      ...item,
      ...decision,
      canReview: !row.resolution && mayReview(project, actor, item.reviewer),
      impacts: items,
      ...(row.resolution
        ? { resolution: decode(resolutionSchema, row.resolution) }
        : {}),
    });
  }

  return {
    // Called in the same write transaction that inserts the replacement snapshot.
    record(project: string, before: Ref, after: Ref, detectedAt: string) {
      const configured =
        configurations.getActive(project)?.manifest.sourceChangeReviewer;
      const reviewer =
        configured &&
        authority.authorize(configured, project, "knowledge.confirm")
          ? configured
          : undefined;
      const change = sourceChange.parse({
        id: `change-${hashJson({ project, after })}`,
        before,
        after,
        detectedAt,
        reviewer,
        ...findImpacts(project, after),
      });
      insert.run(
        project,
        change.id,
        after.id,
        before.revision,
        before.contentHash,
        after.revision,
        after.contentHash,
        detectedAt,
        JSON.stringify(change),
      );
    },
    list(
      project: string,
      actor: string,
      offset: number,
      filter: z.output<typeof sourceChangeFilter> = "all",
    ) {
      return readTransaction(db, () => {
        const queue = queueParameters(project, actor);
        if (filter === "reviewable" && !queue.$canReview)
          return { changes: [], hasMore: false };
        const rows = list.all({
          ...queue,
          $filter: filter,
          $offset: offset,
        });
        return {
          changes: rows
            .slice(0, pageSize)
            .map((row) => view(project, actor, row)),
          hasMore: rows.length > pageSize && offset < 10_000,
        };
      });
    },
    attention(project: string, actor: string) {
      return readTransaction(db, () => {
        const queue = queueParameters(project, actor);
        return {
          pending: queue.$canReview
            ? Number(attention.get(queue)?.pending ?? 0)
            : 0,
        };
      });
    },
    resolve(
      project: string,
      actor: string,
      changeId: string,
      input: z.input<typeof sourceChangeDecision>,
    ) {
      const decision = sourceChangeDecision.parse(input);
      return writeTransaction(db, () => {
        if (!authority.authorize(actor, project, "knowledge.confirm"))
          return { status: "forbidden" as const };
        const row = inspect.get({ $project: project, $id: id.parse(changeId) });
        if (!row) return { status: "not_found" as const };
        const change = view(project, actor, row);
        if (!mayReview(project, actor, change.reviewer))
          return { status: "forbidden" as const };
        if (hashJson(change.after) !== hashJson(decision.after))
          return { status: "conflict" as const };
        const sanitized = {
          ...decision,
          rationale: String(redactSensitiveValue(decision.rationale)),
          reviewer: actor,
        };
        if (change.resolution) {
          const { reviewedAt: _time, ...existing } = change.resolution;
          return hashJson(existing) === hashJson(sanitized)
            ? { status: "ok" as const, change }
            : { status: "conflict" as const };
        }
        const resolution = resolutionSchema.parse({
          ...sanitized,
          reviewedAt: new Date().toISOString(),
        });
        const ledgers = {
          decision: recordDecisionReview,
          decision_link: recordDecisionLinkReview,
        };
        const ledger = "kind" in change ? ledgers[change.kind] : recordReview;
        ledger.run(project, change.id, JSON.stringify(resolution));
        return {
          status: "ok" as const,
          change: { ...change, canReview: false, resolution },
        };
      });
    },
  };
}
