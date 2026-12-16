import type { DatabaseSync } from "node:sqlite";

export function persistLegacyApproval(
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
  db.prepare(
    `
    INSERT INTO ticket_events (ticket_id, type, actor, payload, created_at)
    VALUES (?, 'ticket.approved', ?, ?, ?)
  `,
  ).run(
    ticketId,
    actor,
    JSON.stringify({ approved_revision_id: approvedRevision, description }),
    createdAt,
  );
}
