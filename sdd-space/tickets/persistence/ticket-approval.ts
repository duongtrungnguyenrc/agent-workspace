import type { DatabaseSync } from "node:sqlite";
import { appendTicketEvent } from "./ticket-history.ts";

export function persistTicketApproval(
  db: DatabaseSync,
  ticketId: number,
  actor: string,
  description: string,
  createdAt: string,
) {
  const plan = db
    .prepare(
      `
    SELECT id FROM ticket_revisions
    WHERE ticket_id = ? AND kind = 'execution_plan'
    ORDER BY id DESC LIMIT 1
  `,
    )
    .get(ticketId);
  const approvedRevision = plan?.id ?? null;
  const knowledge = db
    .prepare("SELECT MAX(id) AS id FROM ticket_knowledge_revisions WHERE ticket_id = ?")
    .get(ticketId);
  db.prepare(
    `
    UPDATE tickets SET user_reviewed = 1, approved_revision_id = ?, approved_knowledge_revision_id = ?, candidate_gate_required = 1, updated_at = ?
    WHERE id = ?
  `,
  ).run(approvedRevision, knowledge?.id ?? null, createdAt, ticketId);
  appendTicketEvent(
    db,
    ticketId,
    "ticket.approved",
    { approved_revision_id: approvedRevision, knowledge_revision_id: knowledge?.id ?? null, description },
    actor,
    createdAt,
  );
}
