import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { evidence, id, revisionRef, sourceSnapshot } from "../contracts/v0.ts";
import {
  sourceIsPublicHistory,
  sourceIsVisible,
} from "./knowledge-visibility.ts";
import { writeTransaction } from "./transaction.ts";

export function createKnowledgeProvenanceStore(db: DatabaseSync) {
  const insertSnapshot = db.prepare(`
    INSERT INTO sdd_source_snapshots
      (project_id, source_id, revision, content_hash, document)
    VALUES (?, ?, ?, ?, ?)
  `);
  const getSnapshot = db.prepare(`
    SELECT document FROM sdd_source_snapshots
    WHERE project_id = ? AND source_id = ? AND revision = ? AND content_hash = ?
  `);
  const visibleCurrent = db.prepare(`
    SELECT 1 FROM sdd_source_snapshots s
    WHERE project_id = ? AND source_id = ? AND revision = ? AND content_hash = ?
      AND ${sourceIsVisible("s", "?")}
  `);
  const visibleHistory = db.prepare(`
    SELECT 1 FROM sdd_source_snapshots historic
    WHERE historic.project_id = ? AND historic.source_id = ?
      AND historic.revision = ? AND historic.content_hash = ?
      AND ${sourceIsPublicHistory("historic")}
  `);
  const getClaim = db.prepare(`
    SELECT 1 FROM sdd_knowledge_assertions
    WHERE project_id = ? AND assertion_id = ? AND revision = ? AND content_hash = ?
      AND kind = 'claim'
  `);
  const insertEvidence = db.prepare(`
    INSERT INTO sdd_knowledge_evidence_refs
      (project_id, evidence_id, revision, claim_id, claim_revision, claim_hash,
       source_id, source_revision, source_hash, document)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const evidenceFor = db.prepare(`
    SELECT document FROM sdd_knowledge_evidence_refs
    WHERE project_id = ? AND claim_id = ? AND claim_revision = ? AND claim_hash = ?
    ORDER BY evidence_id, revision
  `);
  const pinnedEvidence = db.prepare(`
    SELECT document FROM sdd_knowledge_evidence_refs
    WHERE project_id = ? AND evidence_id = ? AND revision = ?
      AND json_extract(document, '$.ref.contentHash') = ?
  `);

  return {
    addSnapshot(projectId: string, input: z.input<typeof sourceSnapshot>) {
      const snapshot = sourceSnapshot.parse(input);
      insertSnapshot.run(
        id.parse(projectId),
        snapshot.ref.id,
        snapshot.ref.revision,
        snapshot.ref.contentHash,
        JSON.stringify(snapshot),
      );
      return snapshot;
    },
    getSnapshot(projectId: string, input: z.input<typeof revisionRef>) {
      const ref = revisionRef.parse(input);
      const row = getSnapshot.get(
        projectId,
        ref.id,
        ref.revision,
        ref.contentHash,
      );
      return row && sourceSnapshot.parse(JSON.parse(String(row.document)));
    },
    isCurrentVisible(
      projectId: string,
      ref: z.output<typeof revisionRef>,
      scopes: readonly string[] = [],
    ) {
      return !!visibleCurrent.get(
        projectId,
        ref.id,
        ref.revision,
        ref.contentHash,
        JSON.stringify(scopes),
      );
    },
    isPublicHistory(projectId: string, ref: z.output<typeof revisionRef>) {
      return !!visibleHistory.get(
        projectId,
        ref.id,
        ref.revision,
        ref.contentHash,
      );
    },
    linkEvidence(projectId: string, input: z.input<typeof evidence>) {
      const project = id.parse(projectId);
      const item = evidence.parse(input);
      const claim = item.claim;
      const source = item.provenance.snapshot;
      return writeTransaction(db, () => {
        if (
          !getClaim.get(project, claim.id, claim.revision, claim.contentHash)
        ) {
          throw new Error(
            "Evidence must link to an exact claim revision in this project",
          );
        }
        insertEvidence.run(
          project,
          item.ref.id,
          item.ref.revision,
          claim.id,
          claim.revision,
          claim.contentHash,
          source.id,
          source.revision,
          source.contentHash,
          JSON.stringify(item),
        );
        return item;
      });
    },
    getEvidence(projectId: string, ref: z.output<typeof revisionRef>) {
      const row = pinnedEvidence.get(
        projectId,
        ref.id,
        ref.revision,
        ref.contentHash,
      );
      return row && evidence.parse(JSON.parse(String(row.document)));
    },
    evidenceForClaim(projectId: string, input: z.input<typeof revisionRef>) {
      const ref = revisionRef.parse(input);
      return evidenceFor
        .all(projectId, ref.id, ref.revision, ref.contentHash)
        .map((row) => evidence.parse(JSON.parse(String(row.document))));
    },
  };
}
