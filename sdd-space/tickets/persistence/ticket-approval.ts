import type { DatabaseSync } from "node:sqlite";
import { appendTicketEvent, persistTicketTransition } from "./ticket-history.ts";

export function persistTicketApproval(
  db: DatabaseSync,
  ticketId: number,
  actor: string,
  description: string,
  createdAt: string,
) {
  const status = db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticketId)?.status;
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
  if (status === "open") {
    persistTicketTransition(
      db,
      ticketId,
      "ready_to_implement",
      "ticket.status_changed",
      {
        from: status,
        to: "ready_to_implement",
        reason: "plan_approved",
      },
      createdAt,
    );
  }
}

export function backfillApprovedTicketQueue(db: DatabaseSync, stamp: string) {
  const migration = db
    .prepare(
      `
    INSERT OR IGNORE INTO workspace_settings(key, value, updated_at)
    VALUES ('migration_ready_to_implement', '1', ?)
  `,
    )
    .run(stamp);
  if (!migration.changes) return;
  const tickets = db
    .prepare(
      `
    SELECT id FROM tickets
    WHERE type = 'task' AND status = 'open' AND user_reviewed = 1
      AND local_review = 'pending'
      AND NOT EXISTS (SELECT 1 FROM ticket_commits WHERE ticket_id = tickets.id)
  `,
    )
    .all();
  for (const { id } of tickets) {
    persistTicketTransition(
      db,
      Number(id),
      "ready_to_implement",
      "ticket.status_changed",
      {
        from: "open",
        to: "ready_to_implement",
        reason: "previously_approved_plan",
      },
      stamp,
    );
  }
}
