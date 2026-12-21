import {
  excerptText,
  readPendingFeedback,
  readPlanHistory,
  readTicketVersionSummaryMap,
} from "./ticket-versions.ts";

export function normalizeTicketRow(row) {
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

export function findTicket(db, id) {
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(Number(id));
  if (!ticket) return null;
  const full = normalizeTicketRow(ticket);
  full.parent = full.parent_id
    ? normalizeTicketRow(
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
    .map(normalizeTicketRow);
  full.revisions = db
    .prepare(
      `
      SELECT r.*, v.version
      FROM ticket_revisions r
      LEFT JOIN ticket_versions v ON v.id = r.version_id
      WHERE r.ticket_id = ?
      ORDER BY r.id
    `,
    )
    .all(full.id);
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
  full.plan_history = readPlanHistory(db, full.id, full);
  full.pending_feedback = readPendingFeedback(db, full.id);
  const latestVersion = full.plan_history.at(-1);
  const latestReason = latestVersion?.reasons.at(-1);
  const latestPending = full.pending_feedback.at(-1);
  full.plan_version = latestVersion?.version ?? 0;
  full.pending_feedback_count = full.pending_feedback.length;
  full.latest_revision_reason = excerptText(latestReason?.text);
  full.latest_pending_feedback = excerptText(latestPending?.text);
  return full;
}

export function listTickets(db) {
  const summaries = readTicketVersionSummaryMap(db);
  return db
    .prepare("SELECT * FROM tickets ORDER BY updated_at DESC, id DESC")
    .all()
    .map((row) => {
      const normalized = normalizeTicketRow(row);
      const summary = summaries.get(normalized.id);
      return {
        ...normalized,
        plan_version: summary?.plan_version ?? 0,
        pending_feedback_count: summary?.pending_feedback_count ?? 0,
        latest_revision_reason: summary?.latest_revision_reason ?? null,
        latest_pending_feedback: summary?.latest_pending_feedback ?? null,
      };
    });
}

export function summarizeTicket(row) {
  if (!row) return null;
  return normalizeTicketRow({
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

export function readTicketSearchRelations(db, ticket) {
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
