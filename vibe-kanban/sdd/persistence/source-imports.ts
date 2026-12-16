import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { redactSensitiveValue } from "../../server/gateway/security.ts";
import { hashJson } from "../application/content-hash.ts";
import { SourceConnectorError } from "../application/source-connector.ts";
import {
  importedSource,
  sourceItemInput,
  type manualSourceInput,
} from "../contracts/sources.ts";
import { id, revisionRef } from "../contracts/v0.ts";
import { artifactDigest } from "../filesystem/artifact-blobs.ts";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import { createSourceChanges } from "./source-changes.ts";
import { readTransaction, writeTransaction } from "./transaction.ts";

export const sourceImportsSchema = `
  CREATE TABLE sdd_source_imports (
    project_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    document TEXT NOT NULL,
    source_text TEXT NOT NULL,
    PRIMARY KEY (project_id, source_id, revision),
    FOREIGN KEY (project_id, source_id, revision, content_hash)
      REFERENCES sdd_source_snapshots(project_id, source_id, revision, content_hash)
  ) STRICT;
`;

export const sourceRefreshSchema = `
  CREATE TABLE sdd_source_refreshes (
    project_id TEXT NOT NULL REFERENCES sdd_projects(id),
    source_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    restricted INTEGER NOT NULL DEFAULT 0 CHECK (restricted IN (0, 1)),
    outcome TEXT,
    checked_at TEXT,
    PRIMARY KEY (project_id, source_id)
  ) STRICT;
`;

function sourceIdFor(provider: string, externalKey: string) {
  return `source-${hashJson({ provider, externalKey })}`;
}

type Refresh = Readonly<{ project: string; sourceId: string; attempt: number }>;

export function createSourceImports(db: DatabaseSync) {
  const provenance = createKnowledgeProvenanceStore(db);
  let changes: ReturnType<typeof createSourceChanges> | undefined;
  const latest = db.prepare(`
    SELECT s.revision, s.content_hash, json_extract(s.document, '$.permissionScope') AS scope, i.document
    FROM sdd_source_snapshots s
    LEFT JOIN sdd_source_imports i USING (project_id, source_id, revision, content_hash)
    WHERE s.project_id = ? AND s.source_id = ? ORDER BY s.revision DESC LIMIT 1
  `);
  const insert = db.prepare(`
    INSERT INTO sdd_source_imports (project_id, source_id, revision, content_hash, document, source_text)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const pinned = db.prepare(`
    SELECT document, source_text FROM sdd_source_imports
    WHERE project_id = ? AND source_id = ? AND revision = ? AND content_hash = ?
  `);
  const begin = db.prepare(`
    INSERT INTO sdd_source_refreshes (project_id, source_id, attempt)
    VALUES (?, ?, 1)
    ON CONFLICT (project_id, source_id) DO UPDATE SET attempt = attempt + 1
    RETURNING attempt
  `);
  const refreshState = db.prepare(`
    SELECT attempt, restricted, outcome, checked_at FROM sdd_source_refreshes
    WHERE project_id = ? AND source_id = ?
  `);
  const finish = db.prepare(`
    UPDATE sdd_source_refreshes
    SET outcome = ?, checked_at = ?, restricted = coalesce(?, restricted)
    WHERE project_id = ? AND source_id = ? AND attempt = ?
  `);

  function nextAttempt(project: string, sourceId: string) {
    return Number(begin.get(project, sourceId)!.attempt);
  }

  function store(
    project: string,
    input: z.input<typeof sourceItemInput>,
    refresh?: Refresh,
  ) {
    const { text, ...fields } = sourceItemInput.parse(
      redactSensitiveValue(input),
    );
    const { permissionScope, ...metadata } = fields;
    const scopes = [...new Set(permissionScope)].sort();
    const sourceId = sourceIdFor(fields.provider, fields.externalKey);
    if (refresh && sourceId !== refresh.sourceId)
      throw new SourceConnectorError("invalid_response");
    const rawHash = artifactDigest(Buffer.from(text, "utf8"));
    const hash = hashJson({ ...metadata, permissionScope: scopes, rawHash });
    const current = latest.get(project, sourceId);
    if (current?.document) {
      const known = importedSource.parse(JSON.parse(String(current.document)));
      // Opaque upstream revisions are only compared for equality via the hash.
      // Jira's timestamp prevents a delayed response from becoming current.
      const olderJiraUpdate =
        fields.provider.startsWith("jira-") &&
        Date.parse(fields.upstreamRevision ?? "") <
          Date.parse(known.snapshot.upstreamRevision ?? "");
      if (refresh && olderJiraUpdate)
        throw new SourceConnectorError("invalid_response");
      if (current.content_hash === hash || olderJiraUpdate) {
        return { ...known, changed: false };
      }
    }
    const revision = Number(current?.revision ?? 0) + 1;
    const snapshot = provenance.addSnapshot(project, {
      ...metadata,
      schemaVersion: 0,
      ref: { id: sourceId, revision, contentHash: hash },
      fetchedAt: new Date().toISOString(),
      permissionScope: scopes,
    });
    const record = importedSource.parse({
      snapshot,
      raw: { id: sourceId, revision, contentHash: rawHash },
      trust: "source_observation",
    });
    insert.run(project, sourceId, revision, hash, JSON.stringify(record), text);
    if (current?.document) {
      changes ??= createSourceChanges(db);
      changes.record(
        project,
        {
          id: sourceId,
          revision: Number(current.revision),
          contentHash: String(current.content_hash),
        },
        snapshot.ref,
        snapshot.fetchedAt,
      );
    }
    return { ...record, changed: true };
  }

  function ingest(project: string, input: z.input<typeof sourceItemInput>) {
    return writeTransaction(db, () => store(id.parse(project), input));
  }

  return {
    ingest,
    ingestInSnapshot(project: string, input: z.input<typeof sourceItemInput>) {
      return store(id.parse(project), input);
    },
    // The caller holds a write transaction for authorization and audit.
    restrictImported(project: string, provider: string, externalKey: string) {
      const sourceId = sourceIdFor(provider, externalKey);
      if (!latest.get(project, sourceId)?.document)
        throw new SourceConnectorError("not_found");
      const attempt = nextAttempt(project, sourceId);
      finish.run(
        "operator_restricted",
        new Date().toISOString(),
        1,
        project,
        sourceId,
        attempt,
      );
      return sourceId;
    },
    beginRefresh(projectId: string, provider: string, externalKey: string) {
      const project = id.parse(projectId);
      const sourceId = sourceIdFor(provider, externalKey);
      return {
        project,
        sourceId,
        attempt: nextAttempt(project, sourceId),
      };
    },
    completeRefresh(
      refresh: Refresh,
      input: z.input<typeof sourceItemInput>,
      authorize: () => void,
    ) {
      const { project, sourceId, attempt } = refresh;
      return writeTransaction(db, () => {
        authorize();
        if (refreshState.get(project, sourceId)?.attempt !== attempt)
          throw new SourceConnectorError("superseded");
        const result = store(project, input, refresh);
        finish.run(
          "available",
          new Date().toISOString(),
          0,
          project,
          sourceId,
          attempt,
        );
        return result;
      });
    },
    failRefresh(
      { project, sourceId, attempt }: Refresh,
      error: SourceConnectorError,
    ) {
      return (
        finish.run(
          error.code,
          new Date().toISOString(),
          error.code === "restricted" ? 1 : null,
          project,
          sourceId,
          attempt,
        ).changes === 1
      );
    },
    manual(project: string, input: z.output<typeof manualSourceInput>) {
      return ingest(project, {
        provider: "manual",
        externalKey: input.key,
        title: input.title,
        origin: input.filename ? "document" : "user",
        locator: input.filename
          ? `file:${input.filename}`
          : `manual:${input.key}`,
        permissionScope: [],
        text: input.text,
      });
    },
    inspect(
      projectId: string,
      input: z.input<typeof revisionRef>,
      allowedScopes: readonly string[] = [],
    ) {
      const project = id.parse(projectId);
      const ref = revisionRef.parse(input);
      return readTransaction(db, () => {
        const current = latest.get(project, ref.id);
        const row = pinned.get(project, ref.id, ref.revision, ref.contentHash);
        const refresh = refreshState.get(project, ref.id);
        if (!current || !row || refresh?.restricted === 1) return undefined;
        const item = importedSource.parse(JSON.parse(String(row.document)));
        const required = [
          ...item.snapshot.permissionScope,
          ...JSON.parse(String(current.scope)),
        ];
        if (required.some((scope) => !allowedScopes.includes(scope)))
          return undefined;
        const text = String(row.source_text);
        if (artifactDigest(Buffer.from(text, "utf8")) !== item.raw.contentHash)
          throw new Error("Source text cannot be verified");
        return {
          ...item,
          text,
          ...(refresh?.checked_at && {
            lastRefresh: {
              outcome: String(refresh.outcome),
              checkedAt: String(refresh.checked_at),
            },
          }),
          freshness:
            current.revision === ref.revision
              ? ("current" as const)
              : ("stale" as const),
        };
      });
    },
  };
}
