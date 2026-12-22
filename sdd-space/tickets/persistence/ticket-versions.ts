import type { DatabaseSync } from "node:sqlite";

export const FEEDBACK_EVENT_TYPES = [
  "ticket.user_commented",
  "ticket.plan_changes_requested",
  "ticket.question_answered",
  "ticket.local_review_changes_requested",
] as const;

export interface TicketFeedbackEvent {
  event_id: number;
  type: string;
  actor: string;
  text: string;
  created_at: string;
}

export interface PlanVersionReasonRecord {
  kind: "feedback" | "rationale";
  event_id: number | null;
  type: string;
  actor: string;
  text: string;
  created_at: string;
}

export interface PlanVersionRecord {
  id: number;
  version: number;
  actor: string;
  created_at: string;
  kinds: string[];
  revision_ids: number[];
  approved: boolean;
  rationale: string | null;
  reasons: PlanVersionReasonRecord[];
  legacy_untracked: boolean;
}

export interface TicketVersionSummary {
  plan_version: number;
  pending_feedback_count: number;
  latest_revision_reason: string | null;
  latest_pending_feedback: string | null;
}

const FEEDBACK_EVENT_SET = new Set<string>(FEEDBACK_EVENT_TYPES);

function parsePayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(raw || "{}"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function isAutoFeedbackEvent(event: { type: string; actor: string }): boolean {
  if (!FEEDBACK_EVENT_SET.has(event.type)) return false;
  if (event.type === "ticket.user_commented") return event.actor !== "agent";
  return true;
}

export function extractFeedbackText(event: { type: string; payload: Record<string, unknown> }): string {
  const payload = event.payload || {};
  if (event.type === "ticket.user_commented") return String(payload.comment || "").trim();
  if (event.type === "ticket.plan_changes_requested") {
    return String(payload.comment || payload.description || "").trim();
  }
  if (event.type === "ticket.question_answered") {
    const question = String(payload.question || "").trim();
    const answer = String(payload.answer || "").trim();
    return question ? `Q: ${question} -> A: ${answer}` : answer;
  }
  if (event.type === "ticket.local_review_changes_requested") {
    return String(payload.description || "Changes requested during local review").trim();
  }
  return String(payload.comment || payload.description || payload.answer || payload.reason || event.type).trim();
}

export function excerptText(value: string | null | undefined, max = 160): string | null {
  const normalized = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return null;
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max - 1).trimEnd()}…`;
}

export function backfillTicketVersions(db: DatabaseSync) {
  const rows = db
    .prepare(
      `
      SELECT id, ticket_id, kind, created_at
      FROM ticket_revisions
      WHERE version_id IS NULL
      ORDER BY ticket_id ASC, id ASC
    `,
    )
    .all() as Array<{ id: number; ticket_id: number; kind: string; created_at: string }>;
  if (!rows.length) return;

  const insertVersion = db.prepare(
    `
    INSERT INTO ticket_versions(ticket_id, version, actor, rationale, created_at)
    VALUES (?, ?, 'unknown', '', ?)
  `,
  );
  const attachRevision = db.prepare("UPDATE ticket_revisions SET version_id = ? WHERE id = ?");
  const maxVersionQuery = db.prepare(
    "SELECT COALESCE(MAX(version), 0) AS max_version FROM ticket_versions WHERE ticket_id = ?",
  );

  let currentTicketId: number | null = null;
  let nextVersion = 0;
  let group: { createdAt: string; kinds: Set<string>; revisionIds: number[] } | null = null;

  const flush = () => {
    if (currentTicketId === null || !group) return;
    nextVersion += 1;
    const result = insertVersion.run(currentTicketId, nextVersion, group.createdAt);
    const versionId = Number(result.lastInsertRowid);
    for (const revisionId of group.revisionIds) {
      attachRevision.run(versionId, revisionId);
    }
    group = null;
  };

  for (const row of rows) {
    if (row.ticket_id !== currentTicketId) {
      flush();
      currentTicketId = row.ticket_id;
      nextVersion = Number(maxVersionQuery.get(currentTicketId)?.max_version || 0);
    }
    if (group && !group.kinds.has(row.kind)) {
      const sameStamp =
        row.created_at === group.createdAt ||
        Math.abs(Date.parse(row.created_at) - Date.parse(group.createdAt)) <= 1000;
      if (sameStamp) {
        group.kinds.add(row.kind);
        group.revisionIds.push(row.id);
        continue;
      }
    }
    flush();
    group = {
      createdAt: row.created_at,
      kinds: new Set([row.kind]),
      revisionIds: [row.id],
    };
  }
  flush();
}

export function readPendingFeedback(db: DatabaseSync, ticketId: number): TicketFeedbackEvent[] {
  const placeholders = FEEDBACK_EVENT_TYPES.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `
      SELECT id, type, actor, payload, created_at
      FROM ticket_events
      WHERE ticket_id = ?
        AND type IN (${placeholders})
        AND NOT EXISTS (SELECT 1 FROM ticket_version_reasons r WHERE r.event_id = ticket_events.id)
      ORDER BY id ASC
    `,
    )
    .all(ticketId, ...FEEDBACK_EVENT_TYPES) as Array<{
    id: number;
    type: string;
    actor: string;
    payload: string;
    created_at: string;
  }>;
  return rows
    .filter((row) => isAutoFeedbackEvent(row))
    .map((row) => ({
      event_id: row.id,
      type: row.type,
      actor: row.actor,
      text: extractFeedbackText({ type: row.type, payload: parsePayload(row.payload) }),
      created_at: row.created_at,
    }));
}

export function readLatestTicketVersionNumber(db: DatabaseSync, ticketId: number): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(version), 0) AS max_version FROM ticket_versions WHERE ticket_id = ?")
    .get(ticketId) as { max_version: number } | undefined;
  return Number(row?.max_version || 0);
}

export function createTicketVersion(
  db: DatabaseSync,
  input: {
    ticketId: number;
    actor: string;
    rationale: string;
    createdAt: string;
    feedbackEvents: Array<{
      id: number;
      type: string;
      actor: string;
      payload?: Record<string, unknown>;
      text?: string;
      created_at: string;
    }>;
  },
) {
  const nextVersion = readLatestTicketVersionNumber(db, input.ticketId) + 1;
  const result = db
    .prepare(
      `
      INSERT INTO ticket_versions(ticket_id, version, actor, rationale, created_at)
      VALUES (?, ?, ?, ?, ?)
    `,
    )
    .run(input.ticketId, nextVersion, input.actor, input.rationale, input.createdAt);
  const versionId = Number(result.lastInsertRowid);
  const insertReason = db.prepare(
    `
    INSERT INTO ticket_version_reasons(version_id, event_id, reason_type, actor, excerpt, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
  );
  for (const event of input.feedbackEvents) {
    const text =
      event.text !== undefined
        ? event.text.trim()
        : extractFeedbackText({ type: event.type, payload: parsePayload(event.payload) });
    insertReason.run(versionId, event.id, event.type, event.actor, text, event.created_at);
  }
  return { id: versionId, version: nextVersion };
}

export function readPlanHistory(
  db: DatabaseSync,
  ticketId: number,
  ticket: { user_reviewed: boolean; approved_revision_id: number | null },
): PlanVersionRecord[] {
  const versions = db
    .prepare(
      `
      SELECT id, version, actor, rationale, created_at
      FROM ticket_versions
      WHERE ticket_id = ?
      ORDER BY version ASC
    `,
    )
    .all(ticketId) as Array<{ id: number; version: number; actor: string; rationale: string; created_at: string }>;
  if (!versions.length) return [];

  const revisions = db
    .prepare(
      `
      SELECT id, kind, version_id
      FROM ticket_revisions
      WHERE ticket_id = ? AND version_id IS NOT NULL
      ORDER BY id ASC
    `,
    )
    .all(ticketId) as Array<{ id: number; kind: string; version_id: number }>;

  const reasonRows = db
    .prepare(
      `
      SELECT r.version_id, r.event_id, r.reason_type, r.actor, r.excerpt, r.created_at
      FROM ticket_version_reasons r
      INNER JOIN ticket_versions v ON v.id = r.version_id
      WHERE v.ticket_id = ?
      ORDER BY r.id ASC
    `,
    )
    .all(ticketId) as Array<{
    version_id: number;
    event_id: number;
    reason_type: string;
    actor: string;
    excerpt: string;
    created_at: string;
  }>;

  const revisionsByVersion = new Map<number, Array<{ id: number; kind: string }>>();
  for (const rev of revisions) {
    const list = revisionsByVersion.get(rev.version_id) || [];
    list.push({ id: rev.id, kind: rev.kind });
    revisionsByVersion.set(rev.version_id, list);
  }

  const reasonsByVersion = new Map<number, typeof reasonRows>();
  for (const reason of reasonRows) {
    const list = reasonsByVersion.get(reason.version_id) || [];
    list.push(reason);
    reasonsByVersion.set(reason.version_id, list);
  }

  return versions.map((versionRow) => {
    const attached = revisionsByVersion.get(versionRow.id) || [];
    const kinds: string[] = [];
    for (const rev of attached) {
      if (!kinds.includes(rev.kind)) kinds.push(rev.kind);
    }
    const revisionIds = attached.map((rev) => rev.id);
    const linked = reasonsByVersion.get(versionRow.id) || [];
    const rationale = String(versionRow.rationale || "").trim() || null;
    const reasons: PlanVersionReasonRecord[] = [
      ...linked.map((r) => ({
        kind: "feedback" as const,
        event_id: r.event_id,
        type: r.reason_type,
        actor: r.actor,
        text: r.excerpt,
        created_at: r.created_at,
      })),
      ...(rationale
        ? [
            {
              kind: "rationale" as const,
              event_id: null,
              type: "agent.rationale",
              actor: versionRow.actor,
              text: rationale,
              created_at: versionRow.created_at,
            },
          ]
        : []),
    ];
    return {
      id: versionRow.id,
      version: versionRow.version,
      actor: versionRow.actor,
      created_at: versionRow.created_at,
      kinds,
      revision_ids: revisionIds,
      approved: Boolean(
        ticket.user_reviewed &&
        ticket.approved_revision_id != null &&
        revisionIds.includes(ticket.approved_revision_id),
      ),
      rationale,
      reasons,
      legacy_untracked: versionRow.version > 1 && linked.length === 0 && !rationale,
    };
  });
}

export function readTicketVersionSummaryMap(db: DatabaseSync): Map<number, TicketVersionSummary> {
  const summaries = new Map<number, TicketVersionSummary>();
  const ensure = (ticketId: number) => {
    let entry = summaries.get(ticketId);
    if (!entry) {
      entry = {
        plan_version: 0,
        pending_feedback_count: 0,
        latest_revision_reason: null,
        latest_pending_feedback: null,
      };
      summaries.set(ticketId, entry);
    }
    return entry;
  };

  // Query 1: latest version per ticket.
  const latestVersions = db
    .prepare(
      `
      SELECT v.id, v.ticket_id, v.version, v.rationale
      FROM ticket_versions v
      INNER JOIN (
        SELECT ticket_id, MAX(version) AS max_version
        FROM ticket_versions
        GROUP BY ticket_id
      ) latest ON latest.ticket_id = v.ticket_id AND latest.max_version = v.version
    `,
    )
    .all() as Array<{ id: number; ticket_id: number; version: number; rationale: string }>;

  const versionIdToTicket = new Map<number, { ticketId: number; rationale: string }>();
  for (const row of latestVersions) {
    const entry = ensure(row.ticket_id);
    entry.plan_version = Number(row.version);
    entry.latest_revision_reason = excerptText(row.rationale);
    versionIdToTicket.set(row.id, { ticketId: row.ticket_id, rationale: row.rationale });
  }

  // Query 2: linked reasons for those latest versions (prefer the latest linked feedback reason).
  if (versionIdToTicket.size > 0) {
    const latestReasons = db
      .prepare(
        `
        SELECT r.version_id, r.excerpt
        FROM ticket_version_reasons r
        INNER JOIN (
          SELECT v.id AS version_id
          FROM ticket_versions v
          INNER JOIN (
            SELECT ticket_id, MAX(version) AS max_version
            FROM ticket_versions
            GROUP BY ticket_id
          ) latest ON latest.ticket_id = v.ticket_id AND latest.max_version = v.version
        ) lv ON lv.version_id = r.version_id
        ORDER BY r.id ASC
      `,
      )
      .all() as Array<{ version_id: number; excerpt: string }>;
    for (const row of latestReasons) {
      const target = versionIdToTicket.get(row.version_id);
      if (!target) continue;
      const text = excerptText(row.excerpt);
      if (text) ensure(target.ticketId).latest_revision_reason = text;
    }
  }

  // Query 3: unaddressed candidate feedback events across all tickets.
  const placeholders = FEEDBACK_EVENT_TYPES.map(() => "?").join(", ");
  const pendingRows = db
    .prepare(
      `
      SELECT ticket_id, type, actor, payload
      FROM ticket_events
      WHERE type IN (${placeholders})
        AND NOT EXISTS (SELECT 1 FROM ticket_version_reasons r WHERE r.event_id = ticket_events.id)
      ORDER BY id ASC
    `,
    )
    .all(...FEEDBACK_EVENT_TYPES) as Array<{
    ticket_id: number;
    type: string;
    actor: string;
    payload: string;
  }>;
  for (const row of pendingRows) {
    if (!isAutoFeedbackEvent(row)) continue;
    const entry = ensure(row.ticket_id);
    entry.pending_feedback_count += 1;
    const text = excerptText(extractFeedbackText({ type: row.type, payload: parsePayload(row.payload) }));
    if (text) entry.latest_pending_feedback = text;
  }

  return summaries;
}
