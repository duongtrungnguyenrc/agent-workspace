import type { DatabaseSync } from "node:sqlite";

export function appendTicketEvent(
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

export function appendTicketRevision(
  db: DatabaseSync,
  ticketId: number,
  kind: string,
  content: string,
  versionId: number | null = null,
  createdAt = new Date().toISOString(),
) {
  const result = db
    .prepare("INSERT INTO ticket_revisions(ticket_id, version_id, kind, content, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(ticketId, versionId, kind, content, createdAt);
  return Number(result.lastInsertRowid);
}

// The caller holds a write transaction for the ticket and its audit event.
export function persistTicketTransition(
  db: DatabaseSync,
  ticketId: number,
  status: string,
  eventType: string,
  payload: Record<string, unknown>,
  changedAt: string,
) {
  db.prepare("UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?").run(status, changedAt, ticketId);
  appendTicketEvent(db, ticketId, eventType, payload, "agent", changedAt);
}
