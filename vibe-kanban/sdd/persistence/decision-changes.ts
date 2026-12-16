import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import {
  decisionChange,
  decisionLinkChange,
} from "../contracts/source-changes.ts";
import type { knowledgeRelationship } from "../contracts/knowledge.ts";
import { contextBundle, type claim } from "../contracts/v0.ts";
import { createContextDiscovery } from "./context-discovery.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { createProjectConfigStore } from "./project-config.ts";

export const decisionChangeSchema = `
  CREATE TABLE sdd_decision_changes (
    project_id TEXT NOT NULL,
    id TEXT NOT NULL,
    assertion_id TEXT NOT NULL,
    before_revision INTEGER NOT NULL,
    before_hash TEXT NOT NULL,
    after_revision INTEGER NOT NULL,
    after_hash TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, assertion_id, after_revision),
    FOREIGN KEY (project_id, assertion_id, before_revision, before_hash)
      REFERENCES sdd_knowledge_assertions(project_id, assertion_id, revision, content_hash),
    FOREIGN KEY (project_id, assertion_id, after_revision, after_hash)
      REFERENCES sdd_knowledge_assertions(project_id, assertion_id, revision, content_hash)
  ) STRICT;
  CREATE INDEX sdd_decision_changes_detected
    ON sdd_decision_changes(project_id, detected_at, id);
  CREATE TABLE sdd_decision_change_reviews (
    project_id TEXT NOT NULL,
    change_id TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, change_id),
    FOREIGN KEY (project_id, change_id) REFERENCES sdd_decision_changes(project_id, id)
  ) STRICT;
`;

export const decisionLinkChangeSchema = `
  CREATE TABLE sdd_decision_link_changes (
    project_id TEXT NOT NULL,
    id TEXT NOT NULL,
    assertion_id TEXT NOT NULL,
    before_revision INTEGER,
    before_hash TEXT,
    after_revision INTEGER NOT NULL,
    after_hash TEXT NOT NULL,
    detected_at TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, assertion_id, after_revision),
    CHECK ((before_revision IS NULL) = (before_hash IS NULL)),
    FOREIGN KEY (project_id, assertion_id, before_revision, before_hash)
      REFERENCES sdd_knowledge_assertions(project_id, assertion_id, revision, content_hash),
    FOREIGN KEY (project_id, assertion_id, after_revision, after_hash)
      REFERENCES sdd_knowledge_assertions(project_id, assertion_id, revision, content_hash)
  ) STRICT;
  CREATE INDEX sdd_decision_link_changes_detected
    ON sdd_decision_link_changes(project_id, detected_at, id);
  CREATE TABLE sdd_decision_link_change_reviews (
    project_id TEXT NOT NULL,
    change_id TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (project_id, change_id),
    FOREIGN KEY (project_id, change_id) REFERENCES sdd_decision_link_changes(project_id, id)
  ) STRICT;
`;

type Claim = z.output<typeof claim>;
type Link = z.output<typeof knowledgeRelationship>;
type Ref = Claim["ref"];

function same(first: Ref, second: Ref) {
  return (
    first.id === second.id &&
    first.revision === second.revision &&
    first.contentHash === second.contentHash
  );
}

function entries(bundle: Omit<z.output<typeof contextBundle>, "ref">) {
  return [
    ...bundle.mandatory,
    ...bundle.relevant,
    ...bundle.historical,
    ...bundle.potentialConflicts,
  ];
}

export function createDecisionChangeWriter(db: DatabaseSync) {
  const configurations = createProjectConfigStore(db);
  const authority = createLocalProjectAuthority(db);
  const contexts = db.prepare(`
    SELECT run.id, session.bundle
    FROM sdd_workflow_runs run
    JOIN sdd_workflow_context_sessions session ON session.run_id = run.id
    WHERE run.project_id = $project
      AND session.ordinal = (
        SELECT max(newer.ordinal) FROM sdd_workflow_context_sessions newer WHERE newer.run_id = run.id
      )
      AND EXISTS (
        SELECT 1 FROM json_tree(session.bundle) pin
        WHERE pin.key IN ('ref', 'claim', 'conflictingClaim') AND pin.type = 'object'
          AND pin.value ->> '$.id' = $id AND pin.value ->> '$.revision' = $revision
          AND pin.value ->> '$.contentHash' = $hash
      )
    ORDER BY run.updated_at DESC, run.id LIMIT 101
  `);
  const insert = db.prepare(`
    INSERT INTO sdd_decision_changes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  function reviewer(project: string) {
    const configured =
      configurations.getActive(project)?.manifest.sourceChangeReviewer;
    return configured &&
      authority.authorize(configured, project, "knowledge.confirm")
      ? configured
      : undefined;
  }

  function recordClaim(
    project: string,
    prior: Claim,
    replacement: Claim,
    at: string,
  ) {
    const sameRevision = (ref: Claim["ref"]) =>
      ref.id === prior.ref.id &&
      ref.revision === prior.ref.revision &&
      ref.contentHash === prior.ref.contentHash;
    const rows = contexts.all({
      $project: project,
      $id: prior.ref.id,
      $revision: prior.ref.revision,
      $hash: prior.ref.contentHash,
    });
    const impacts = rows.slice(0, 100).flatMap((row) => {
      const bundle = contextBundle.parse(JSON.parse(String(row.bundle)));
      const entry =
        [
          ...bundle.mandatory,
          ...bundle.relevant,
          ...bundle.historical,
          ...(bundle.suggestions ?? []),
        ].find(({ ref }) => sameRevision(ref)) ??
        bundle.potentialConflicts.find(
          ({ conflict }) =>
            conflict &&
            (sameRevision(conflict.claim) ||
              (conflict.kind === "incompatible_claim_values" &&
                sameRevision(conflict.conflictingClaim))),
        );
      return entry
        ? [
            {
              kind: "context" as const,
              runId: String(row.id),
              workItem: bundle.workItem,
              context: bundle.ref,
              configuration: bundle.configuration,
              affected: prior.ref,
              relationshipPath: entry.relationshipPath,
            },
          ]
        : [];
    });
    const change = decisionChange.parse({
      id: `change-${hashJson({ project, decision: replacement.ref })}`,
      kind: "decision",
      subject: replacement.subject,
      before: prior.ref,
      after: replacement.ref,
      detectedAt: at,
      reviewer: reviewer(project),
      impacts,
      impactsTruncated: rows.length > 100,
    });
    insert.run(
      project,
      change.id,
      prior.ref.id,
      prior.ref.revision,
      prior.ref.contentHash,
      replacement.ref.revision,
      replacement.ref.contentHash,
      at,
      JSON.stringify(change),
    );
  }

  function recordLink(
    project: string,
    prior: Link | undefined,
    replacement: Link,
    at: string,
  ) {
    const candidates = db
      .prepare(
        `
      SELECT run.id, session.bundle
      FROM sdd_workflow_runs run
      JOIN sdd_workflow_context_sessions session ON session.run_id = run.id
      WHERE run.project_id = $project
        AND session.ordinal = (
          SELECT max(newer.ordinal) FROM sdd_workflow_context_sessions newer WHERE newer.run_id = run.id
        )
        AND (
          session.bundle ->> '$.workItem.id' = $subject
          OR EXISTS (
            SELECT 1 FROM json_tree(session.bundle) pin
            JOIN sdd_knowledge_assertions edge ON edge.project_id = run.project_id
              AND edge.assertion_id = CASE WHEN pin.type = 'object' THEN pin.value ->> '$.id' END
              AND edge.revision = CASE WHEN pin.type = 'object' THEN pin.value ->> '$.revision' END
              AND edge.content_hash = CASE WHEN pin.type = 'object' THEN pin.value ->> '$.contentHash' END
            WHERE pin.type = 'object' AND edge.kind = 'relationship' AND edge.object_id = $subject
          )
        )
      ORDER BY run.updated_at DESC, run.id LIMIT 101
    `,
      )
      .all({ $project: project, $subject: replacement.subject.id });
    if (!candidates.length) return;
    const discovery = createContextDiscovery(db);
    const entities = createKnowledgeEntityStore(db);
    const impacts = candidates.slice(0, 100).flatMap((row) => {
      const bundle = contextBundle.parse(JSON.parse(String(row.bundle)));
      const { configuration, workItem } = bundle;
      const previous =
        prior &&
        entries(bundle).find(
          (entry) =>
            same(entry.ref, prior.ref) ||
            entry.relationshipPath.some((ref) => same(ref, prior.ref)),
        );
      let current;
      const activeItem = entities.get(project, workItem.id);
      if (
        !previous &&
        configuration &&
        activeItem &&
        same(activeItem.ref, workItem) &&
        configurations.get(configuration)
      ) {
        const updated = discovery.inSnapshot(project, workItem, configuration);
        current = entries(updated).find(
          (entry) =>
            same(entry.ref, replacement.ref) ||
            entry.relationshipPath.some((ref) => same(ref, replacement.ref)),
        );
      }
      const selected = previous ?? current;
      return selected
        ? [
            {
              kind: "context" as const,
              runId: String(row.id),
              workItem,
              context: bundle.ref,
              configuration,
              affected: previous && prior ? prior.ref : replacement.ref,
              relationshipPath: selected.relationshipPath,
            },
          ]
        : [];
    });
    if (!impacts.length && candidates.length <= 100) return;
    const change = decisionLinkChange.parse({
      id: `change-${hashJson({ project, decisionLink: replacement.ref })}`,
      kind: "decision_link",
      subject: replacement.subject,
      decision: replacement.object,
      before: prior?.ref,
      after: replacement.ref,
      lifecycle: replacement.lifecycle,
      detectedAt: at,
      reviewer: reviewer(project),
      impacts,
      impactsTruncated: candidates.length > 100,
    });
    db.prepare(
      "INSERT INTO sdd_decision_link_changes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      project,
      change.id,
      replacement.ref.id,
      prior?.ref.revision ?? null,
      prior?.ref.contentHash ?? null,
      replacement.ref.revision,
      replacement.ref.contentHash,
      at,
      JSON.stringify(change),
    );
  }

  return { recordClaim, recordLink };
}
