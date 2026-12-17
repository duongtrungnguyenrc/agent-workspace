import type { DatabaseSync } from "node:sqlite";

export function appendLegacyTicketEvent(
  db: DatabaseSync,
  ticketId: number,
  type: string,
  payload: Record<string, unknown> = {},
  actor = "agent",
  createdAt = new Date().toISOString(),
) {
  db.prepare("INSERT INTO ticket_events(ticket_id, type, actor, payload, created_at) VALUES (?, ?, ?, ?, ?)").run(
    ticketId,
    type,
    actor,
    JSON.stringify(payload),
    createdAt,
  );
}

export function appendLegacyTicketRevision(db: DatabaseSync, ticketId: number, kind: string, content: string) {
  const result = db
    .prepare("INSERT INTO ticket_revisions(ticket_id, kind, content, created_at) VALUES (?, ?, ?, ?)")
    .run(ticketId, kind, content, new Date().toISOString());
  return Number(result.lastInsertRowid);
}

// The caller holds a write transaction for the ticket and its audit event.
export function persistLegacyTicketTransition(
  db: DatabaseSync,
  ticketId: number,
  status: string,
  eventType: string,
  payload: Record<string, unknown>,
  changedAt: string,
) {
  db.prepare("UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?").run(status, changedAt, ticketId);
  appendLegacyTicketEvent(db, ticketId, eventType, payload, "agent", changedAt);
}
