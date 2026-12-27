import { readKnowledgeRevisions, readRevisionLinks } from "./ticket-knowledge.ts";
import { excerptText, readPendingFeedback, readPlanHistory, readTicketVersionSummaryMap } from "./ticket-versions.ts";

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
    progress_percent: row.descendant_progress_percent ?? row.progress_percent,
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
  full.knowledge_revisions = readKnowledgeRevisions(db, full.id);
  full.revision_links = readRevisionLinks(db, full.id);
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
  full.pending_feedback_count = full.status === "closed" ? 0 : full.pending_feedback.length;
  full.latest_revision_reason = excerptText(latestReason?.text);
  full.latest_pending_feedback = full.status === "closed" ? null : excerptText(latestPending?.text);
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
        pending_feedback_count: normalized.status === "closed" ? 0 : (summary?.pending_feedback_count ?? 0),
        latest_revision_reason: summary?.latest_revision_reason ?? null,
        latest_pending_feedback: normalized.status === "closed" ? null : (summary?.latest_pending_feedback ?? null),
      };
    });
}

export function readTicketSearchExtras(db) {
  const extras = new Map();
  const ensure = (ticketId) => {
    let entry = extras.get(ticketId);
    if (!entry) {
      entry = { revision_reasons: [], commits: [] };
      extras.set(ticketId, entry);
    }
    return entry;
  };
  const reasons = db
    .prepare(
      `SELECT v.ticket_id, r.excerpt, v.rationale
       FROM ticket_versions v
       LEFT JOIN ticket_version_reasons r ON r.version_id = v.id
       ORDER BY v.ticket_id, v.version, r.id`,
    )
    .all();
  for (const row of reasons) {
    const entry = ensure(row.ticket_id);
    if (row.excerpt) entry.revision_reasons.push(row.excerpt);
    if (row.rationale) entry.revision_reasons.push(row.rationale);
  }
  const commits = db.prepare("SELECT ticket_id, commit_hash, branch, message FROM ticket_commits ORDER BY id").all();
  for (const row of commits) {
    const entry = ensure(row.ticket_id);
    entry.commits.push([row.commit_hash, row.branch, row.message].filter(Boolean).join(" "));
  }
  const result = new Map();
  for (const [ticketId, entry] of extras) {
    result.set(ticketId, {
      revision_reasons: [...new Set(entry.revision_reasons)].join("\n"),
      commits: entry.commits.join("\n"),
    });
  }
  return result;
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

export function readTicketsBranchHistory(db, ids) {
  const uniqueIds = [...new Set(ids)].slice(0, 200);
  if (!uniqueIds.length) return { tickets: [], events: [] };
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const ticketRows = db
    .prepare(`SELECT * FROM tickets WHERE id IN (${placeholders}) ORDER BY created_at ASC, id ASC`)
    .all(...uniqueIds);
  const ticketMap = new Map();
  const tickets = ticketRows.map((row) => {
    const normalized = normalizeTicketRow(row);
    const planHistory = readPlanHistory(db, normalized.id, normalized);
    const pendingFeedback = readPendingFeedback(db, normalized.id);
    const revisions = db
      .prepare(
        "SELECT id, ticket_id, version_id, kind, content, created_at FROM ticket_revisions WHERE ticket_id = ? ORDER BY id ASC",
      )
      .all(normalized.id);
    const latestVersion = planHistory.at(-1);
    const entry = {
      id: normalized.id,
      parent_id: normalized.parent_id,
      title: normalized.title,
      type: normalized.type,
      kind: normalized.kind,
      status: normalized.status,
      user_reviewed: normalized.user_reviewed,
      plan_version: latestVersion?.version ?? 0,
      pending_feedback_count: row.status === "closed" ? 0 : pendingFeedback.length,
      created_at: normalized.created_at,
      updated_at: normalized.updated_at,
      plan_history: planHistory,
      pending_feedback: pendingFeedback,
      revisions,
    };
    ticketMap.set(entry.id, entry);
    return entry;
  });
  if (!ticketMap.size) return { tickets: [], events: [] };
  const foundIds = [...ticketMap.keys()];
  const eventPlaceholders = foundIds.map(() => "?").join(", ");
  const events = db
    .prepare(`SELECT * FROM ticket_events WHERE ticket_id IN (${eventPlaceholders}) ORDER BY created_at ASC, id ASC`)
    .all(...foundIds)
    .map((event) => {
      const owner = ticketMap.get(event.ticket_id);
      let payload = {};
      try {
        payload = JSON.parse(event.payload || "{}");
      } catch {
        payload = {};
      }
      return {
        id: event.id,
        ticket_id: event.ticket_id,
        ticket_title: owner?.title ?? `SDD-${event.ticket_id}`,
        ticket_type: owner?.type ?? "task",
        type: event.type,
        actor: event.actor,
        payload,
        created_at: event.created_at,
      };
    });
  return { tickets, events };
}
