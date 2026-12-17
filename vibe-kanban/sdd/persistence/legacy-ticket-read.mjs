export function normalizeLegacyTicketRow(row) {
  if (!row) return row;
  let sourceEvidence = [];
  try {
    sourceEvidence = JSON.parse(row.source_evidence || "[]");
  } catch {
    sourceEvidence = [];
  }
  return {
    ...row,
    user_reviewed: Boolean(row.user_reviewed),
    kind: row.kind || null,
    raw_requirement: row.raw_requirement || "",
    specification: row.specification || "",
    execution_plan: row.execution_plan || "",
    source_snapshot: row.source_snapshot || "",
    source_evidence: Array.isArray(sourceEvidence) ? sourceEvidence : [],
    user_comments: row.user_comments || "",
    open_questions: row.open_questions || "",
    local_review: row.local_review || "pending",
    local_review_note: row.local_review_note || "",
    action_items: row.action_items || "",
    workflow_name: row.workflow_name || null,
    workflow_version: row.workflow_version || null,
    workspace_revision: row.workspace_revision ?? null,
  };
}

export function findLegacyTicket(db, id) {
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(Number(id));
  if (!ticket) return null;
  const full = normalizeLegacyTicketRow(ticket);
  full.parent = full.parent_id
    ? normalizeLegacyTicketRow(
        db
          .prepare("SELECT id, parent_id, title, type, kind, status, user_reviewed FROM tickets WHERE id = ?")
          .get(full.parent_id),
      )
    : null;
  full.children = db
    .prepare(
      "SELECT id, parent_id, title, type, kind, status, user_reviewed FROM tickets WHERE parent_id = ? ORDER BY type, id",
    )
    .all(full.id)
    .map(normalizeLegacyTicketRow);
  full.revisions = db.prepare("SELECT * FROM ticket_revisions WHERE ticket_id = ? ORDER BY id").all(full.id);
  full.commits = db.prepare("SELECT * FROM ticket_commits WHERE ticket_id = ? ORDER BY id").all(full.id);
  full.plan_steps = db
    .prepare(
      "SELECT id, position, title, status, detail, updated_at FROM ticket_plan_steps WHERE ticket_id = ? ORDER BY position",
    )
    .all(full.id);
  full.events = db
    .prepare("SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY id")
    .all(full.id)
    .map((event) => ({ ...event, payload: JSON.parse(event.payload || "{}") }));
  return full;
}

export function listLegacyTickets(db) {
  return db.prepare("SELECT * FROM tickets ORDER BY updated_at DESC, id DESC").all().map(normalizeLegacyTicketRow);
}

function summarizeTicket(row) {
  if (!row) return null;
  return normalizeLegacyTicketRow({
    id: row.id,
    parent_id: row.parent_id,
    title: row.title,
    type: row.type,
    kind: row.kind,
    status: row.status,
    user_reviewed: row.user_reviewed,
    source_type: row.source_type,
    source_id: row.source_id,
    source_url: row.source_url,
    updated_at: row.updated_at,
  });
}

export function readLegacySearchRelations(db, ticket) {
  const parent = ticket.parent_id ? db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticket.parent_id) : null;
  const children = db
    .prepare(
      "SELECT id, parent_id, title, type, kind, status, user_reviewed, source_type, source_id, source_url, updated_at FROM tickets WHERE parent_id = ? ORDER BY type, id",
    )
    .all(ticket.id);
  return {
    ticket: summarizeTicket(ticket),
    parent: summarizeTicket(parent),
    children: children.map(summarizeTicket),
  };
}
