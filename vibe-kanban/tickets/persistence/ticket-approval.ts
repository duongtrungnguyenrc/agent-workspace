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
  db.prepare(
    `
    UPDATE tickets SET user_reviewed = 1, approved_revision_id = ?, updated_at = ?
    WHERE id = ?
  `,
  ).run(approvedRevision, createdAt, ticketId);
  appendTicketEvent(
    db,
    ticketId,
    "ticket.approved",
    { approved_revision_id: approvedRevision, description },
    actor,
    createdAt,
  );
}
