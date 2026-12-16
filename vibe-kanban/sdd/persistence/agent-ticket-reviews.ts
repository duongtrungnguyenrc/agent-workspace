import type { DatabaseSync } from "node:sqlite";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { writeTransaction } from "./transaction.ts";
import { z } from "zod";
import {
  agentTicketHash,
  type AgentTicketApprovalStore,
  type AgentTicketReviewTransaction,
} from "../application/approve-agent-ticket.ts";
import {
  agentTicket,
  executableTicket,
  id,
  revisionRef,
} from "../contracts/v0.ts";

const reviewRecord = z.strictObject({
  projectId: id,
  state: z.enum(["analyzing", "needs_review", "refining"]),
  artifact: agentTicket,
  pins: z.strictObject({ policy: revisionRef, configuration: revisionRef }),
});

export function createAgentTicketReviewStore(db: DatabaseSync) {
  const provenance = createKnowledgeProvenanceStore(db);
  const entities = createKnowledgeEntityStore(db);
  const selectReview = db.prepare(`
    SELECT document FROM sdd_agent_ticket_reviews
    WHERE ticket_id = ? ORDER BY revision DESC LIMIT 1
  `);
  const selectPrevious = db.prepare(`
    SELECT document FROM sdd_agent_ticket_reviews
    WHERE project_id = ? AND ticket_id = ? AND revision < ?
    ORDER BY revision DESC LIMIT 1
  `);
  const selectForItem = db.prepare(`
    SELECT review.document FROM sdd_agent_ticket_reviews review
    WHERE review.project_id = ?
      AND json_extract(review.document, '$.artifact.workItem.id') = ?
      AND json_extract(review.document, '$.artifact.workItem.revision') = ?
      AND json_extract(review.document, '$.artifact.workItem.contentHash') = ?
      AND review.revision = (
        SELECT max(newer.revision) FROM sdd_agent_ticket_reviews newer
        WHERE newer.ticket_id = review.ticket_id
      )
    ORDER BY review.ticket_id LIMIT 20
  `);
  const insertReview = db.prepare(`
    INSERT INTO sdd_agent_ticket_reviews
      (ticket_id, revision, content_hash, project_id, document) VALUES (?, ?, ?, ?, ?)
  `);
  const selectApproval = db.prepare(`
    SELECT document FROM sdd_executable_tickets
    WHERE ticket_id = ? AND revision = ? AND content_hash = ?
  `);
  const insertApproval = db.prepare(`
    INSERT INTO sdd_executable_tickets
      (id, ticket_id, revision, content_hash, project_id, document)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const review: AgentTicketReviewTransaction = {
    currentReview(ticketId) {
      const row = selectReview.get(ticketId);
      return row && reviewRecord.parse(JSON.parse(String(row.document)));
    },
    sourcesAreCurrent({ projectId, artifact }) {
      const item = entities.getRevision(projectId, artifact.workItem);
      return [
        ...(item?.sources ?? []),
        ...artifact.citations.map(({ snapshot }) => snapshot),
      ].every((ref) => provenance.isCurrentVisible(projectId, ref));
    },
    approvedRevision(draft) {
      const row = selectApproval.get(
        draft.id,
        draft.revision,
        draft.contentHash,
      );
      return row && executableTicket.parse(JSON.parse(String(row.document)));
    },
    saveApproval(projectId, ticket) {
      const draft = ticket.approvedAgentTicket;
      insertApproval.run(
        ticket.ref.id,
        draft.id,
        draft.revision,
        draft.contentHash,
        projectId,
        JSON.stringify(ticket),
      );
    },
  };
  const store: AgentTicketApprovalStore = {
    transaction: (action) => writeTransaction(db, () => action(review)),
  };

  return {
    ...store,
    inSnapshot: {
      transaction: <T>(action: (tx: AgentTicketReviewTransaction) => T) =>
        action(review),
    },
    previous(projectId: string, ref: z.output<typeof revisionRef>) {
      const row = selectPrevious.get(projectId, ref.id, ref.revision);
      return row && reviewRecord.parse(JSON.parse(String(row.document)));
    },
    forItem(projectId: string, workItem: z.output<typeof revisionRef>) {
      return selectForItem
        .all(projectId, workItem.id, workItem.revision, workItem.contentHash)
        .map((row) => reviewRecord.parse(JSON.parse(String(row.document))));
    },
    stageReview(input: z.input<typeof reviewRecord>) {
      const record = reviewRecord.parse(input);
      const { artifact, projectId } = record;
      if (agentTicketHash(artifact) !== artifact.ref.contentHash) {
        throw new Error("Draft content does not match its revision hash");
      }
      writeTransaction(db, () => {
        const current = review.currentReview(artifact.ref.id);
        if (
          current &&
          (current.projectId !== projectId ||
            current.artifact.ref.revision >= artifact.ref.revision)
        ) {
          throw new Error(
            "Draft revisions must advance within the same project",
          );
        }
        insertReview.run(
          artifact.ref.id,
          artifact.ref.revision,
          artifact.ref.contentHash,
          projectId,
          JSON.stringify(record),
        );
      });
    },
  };
}
