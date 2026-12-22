import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import { knowledgeEntity, knowledgeSearchInput } from "../contracts/knowledge.ts";
import { id, revisionRef } from "../contracts/v0.ts";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import { entitySourcesAreVisible } from "./knowledge-visibility.ts";
import { writeTransaction } from "./transaction.ts";

const entityInput = knowledgeEntity.omit({ ref: true }).extend({ id });
const reviseEntityInput = knowledgeEntity.pick({ name: true });
export function createKnowledgeEntityStore(db: DatabaseSync) {
  const provenance = createKnowledgeProvenanceStore(db);
  const createIdentity = db.prepare(`
    INSERT INTO sdd_knowledge_entities (project_id, entity_id, kind) VALUES (?, ?, ?)
  `);
  const insertRevision = db.prepare(`
    INSERT INTO sdd_knowledge_entity_revisions
      (project_id, entity_id, revision, content_hash, created_at, document)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const latest = db.prepare(`
    SELECT document FROM sdd_knowledge_entity_revisions
    WHERE project_id = ? AND entity_id = ? ORDER BY revision DESC LIMIT 1
  `);
  const pinned = db.prepare(`
    SELECT document FROM sdd_knowledge_entity_revisions
    WHERE project_id = ? AND entity_id = ? AND revision = ? AND content_hash = ?
  `);
  const search = db.prepare(`
    SELECT r.document FROM sdd_knowledge_entities e
    JOIN sdd_knowledge_entity_revisions r
      ON r.project_id = e.project_id AND r.entity_id = e.entity_id
    WHERE e.project_id = ? AND (? IS NULL OR e.kind = ?)
      AND r.revision = (
        SELECT MAX(revision) FROM sdd_knowledge_entity_revisions
        WHERE project_id = e.project_id AND entity_id = e.entity_id
      )
      AND instr(lower(json_extract(r.document, '$.name')), lower(?)) > 0
      AND ${entitySourcesAreVisible("r", "'[]'")}
    ORDER BY json_extract(r.document, '$.name') COLLATE NOCASE, e.entity_id
    LIMIT ?
  `);

  function save(
    projectId: string,
    identity: { id: string; revision: number },
    properties: Omit<z.infer<typeof knowledgeEntity>, "ref">,
  ) {
    const { schemaVersion, kind, name, description, sources } = properties;
    const body = {
      schemaVersion,
      kind,
      name,
      ...(description !== undefined && { description }),
      ...(sources !== undefined && { sources }),
      ref: identity,
    };
    const entity = knowledgeEntity.parse({
      ...body,
      ref: { ...identity, contentHash: hashJson(body) },
    });
    insertRevision.run(
      projectId,
      entity.ref.id,
      entity.ref.revision,
      entity.ref.contentHash,
      new Date().toISOString(),
      JSON.stringify(entity),
    );
    return entity;
  }

  function createInSnapshot(projectId: string, input: z.input<typeof entityInput>) {
    const { id: entityId, ...fields } = entityInput.parse(input);
    const project = id.parse(projectId);
    if (fields.sources?.some((ref) => !provenance.getSnapshot(project, ref))) {
      throw new Error("Knowledge entity source revision is unavailable in this project");
    }
    createIdentity.run(project, entityId, fields.kind);
    return save(project, { id: entityId, revision: 1 }, fields);
  }

  return {
    createInSnapshot,
    create(projectId: string, input: z.input<typeof entityInput>) {
      return writeTransaction(db, () => createInSnapshot(projectId, input));
    },
    revise(projectId: string, expected: z.input<typeof revisionRef>, input: z.input<typeof reviseEntityInput>) {
      const project = id.parse(projectId);
      const ref = revisionRef.parse(expected);
      const fields = reviseEntityInput.parse(input);
      return writeTransaction(db, () => {
        const row = latest.get(project, ref.id);
        if (!row) return undefined;
        const current = knowledgeEntity.parse(JSON.parse(String(row.document)));
        if (current.ref.revision !== ref.revision || current.ref.contentHash !== ref.contentHash) {
          return undefined;
        }
        return save(project, { id: ref.id, revision: ref.revision + 1 }, { ...current, ...fields });
      });
    },
    get(projectId: string, entityId: string) {
      const row = latest.get(projectId, entityId);
      return row && knowledgeEntity.parse(JSON.parse(String(row.document)));
    },
    getRevision(projectId: string, ref: z.input<typeof revisionRef>) {
      const { id: entityId, revision, contentHash } = revisionRef.parse(ref);
      const row = pinned.get(projectId, entityId, revision, contentHash);
      return row && knowledgeEntity.parse(JSON.parse(String(row.document)));
    },
    search(projectId: string, input: z.input<typeof knowledgeSearchInput>) {
      const { query, kind, limit } = knowledgeSearchInput.parse(input);
      return search
        .all(id.parse(projectId), kind ?? null, kind ?? null, query, limit)
        .map(({ document }) => knowledgeEntity.parse(JSON.parse(String(document))));
    },
  };
}
