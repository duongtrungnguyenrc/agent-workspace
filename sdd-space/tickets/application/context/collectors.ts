import { collectFeatureKnowledge } from "./feature-knowledge.ts";
import type { DatabaseSync } from "node:sqlite";
// @ts-expect-error workspace helper modules are JavaScript
import { parseQuestionSections, questionItems } from "../ticket-questions.mjs";
import { excerptText, readTicketVersionSummaryMap } from "../../persistence/ticket-versions.ts";
import { clampText } from "./byte-budget.ts";
import { diffSnapshotLines } from "./line-diff.ts";

export interface TicketForBrief {
  id: number;
  parent_id: number | null;
  title: string;
  type: string;
  kind: string | null;
  status: string;
  user_reviewed: boolean;
  local_review: string;
  local_review_note?: string;
  branch: string | null;
  base_commit: string | null;
  head_commit: string | null;
  specification: string;
  execution_plan: string;
  raw_requirement?: string;
  source_type?: string | null;
  source_id?: string | null;
  source_url?: string | null;
  source_evidence?: Array<{ type: string; url: string; label?: string; description?: string }>;
  open_questions?: string;
  plan_version?: number;
  progress_percent?: number | null;
  descendant_total?: number;
  descendant_closed?: number;
  pending_feedback_count?: number;
  pending_feedback?: Array<{ event_id: number; type: string; actor: string; text: string; created_at: string }>;
  plan_steps?: Array<{ position: number; title: string; status: string; detail: string }>;
  plan_history?: Array<{
    id: number;
    version: number;
    actor: string;
    created_at: string;
    kinds: string[];
    revision_ids: number[];
    approved: boolean;
    rationale: string | null;
    reasons: Array<{ kind: string; event_id: number | null; type: string; actor: string; text: string }>;
    legacy_untracked: boolean;
  }>;
  revisions?: Array<{ id: number; version_id?: number | null; kind: string; content: string; created_at: string }>;
  commits?: Array<{
    commit_hash: string;
    branch: string | null;
    message: string | null;
    author: string | null;
    created_at: string;
  }>;
  workflow?: {
    name: string | null;
    version: string | null;
    reason: string;
    read: string;
    stage: { key: string; title: string; gate: string | null; workflow: string } | null;
  };
  workspace_drift?: unknown;
}

export function collectGates(ticket: TicketForBrief) {
  const parsed = parseQuestionSections(ticket.open_questions || "");
  const unanswered: Array<{ category: string; index: number; text: string }> = [];
  for (const [category, section] of Object.entries(parsed.sections as Record<string, string>)) {
    const { items } = questionItems(section) as { items: Array<{ text: string; answered: boolean }> };
    items.forEach((item, idx) => {
      if (!item.answered) {
        unanswered.push({ category, index: idx + 1, text: item.text });
      }
    });
  }
  return {
    status: ticket.status,
    user_reviewed: Boolean(ticket.user_reviewed),
    local_review: ticket.local_review || "pending",
    workflow_name: ticket.workflow?.name ?? null,
    workflow_stage: ticket.workflow?.stage?.key ?? null,
    workflow_gate: ticket.workflow?.stage?.gate ?? null,
    workflow_reason: ticket.workflow?.reason || "",
    pending_feedback: ticket.pending_feedback ?? [],
    unanswered_questions: unanswered,
    workspace_drift: ticket.workspace_drift ?? null,
  };
}

export function collectCurrentTask(ticket: TicketForBrief, includeProgress = true) {
  const history = ticket.plan_history ?? [];
  const revisions = ticket.revisions ?? [];
  const revisionsByVersion = new Map<number, Array<{ kind: string; content: string }>>();
  for (const rev of revisions) {
    if (rev.version_id == null) continue;
    const list = revisionsByVersion.get(rev.version_id) ?? [];
    list.push({ kind: rev.kind, content: rev.content });
    revisionsByVersion.set(rev.version_id, list);
  }

  const prevContentByKind = new Map<string, string>();
  const deltas = history.map((version) => {
    const attached = revisionsByVersion.get(version.id) ?? [];
    const diffs: Array<{ kind: string; added: string[]; removed: string[] }> = [];
    for (const rev of attached) {
      const diff = diffSnapshotLines(prevContentByKind.get(rev.kind), rev.content, 6);
      if (diff.added.length || diff.removed.length) {
        diffs.push({ kind: rev.kind, ...diff });
      }
      prevContentByKind.set(rev.kind, rev.content);
    }
    return {
      id: version.id,
      version: version.version,
      actor: version.actor,
      created_at: version.created_at,
      kinds: version.kinds,
      approved: version.approved,
      reasons: version.reasons.map((r) => ({
        kind: r.kind,
        type: r.type,
        actor: r.actor,
        text: clampText(r.text, 240),
      })),
      diffs,
      legacy_untracked: version.legacy_untracked,
    };
  });

  return {
    id: ticket.id,
    title: clampText(ticket.title, 240),
    type: ticket.type,
    kind: ticket.kind,
    ...(includeProgress && ticket.descendant_total
      ? {
          progress_percent: ticket.progress_percent ?? null,
          descendant_total: ticket.descendant_total,
          descendant_closed: ticket.descendant_closed ?? 0,
        }
      : {}),
    branch: excerptText(ticket.branch, 140),
    base_commit: excerptText(ticket.base_commit, 64),
    head_commit: excerptText(ticket.head_commit, 64),
    plan_version: ticket.plan_version ?? history.at(-1)?.version ?? 0,
    specification: ticket.specification || "",
    execution_plan: ticket.execution_plan || "",
    plan_steps: (ticket.plan_steps ?? []).map((step) => ({
      position: step.position,
      title: step.title,
      status: step.status,
      detail: clampText(step.detail, 180),
    })),
    plan_history_deltas: deltas,
    commits: (ticket.commits ?? []).map((commit) => ({
      commit_hash: commit.commit_hash.slice(0, 12),
      branch: commit.branch,
      message: commit.message ? clampText(commit.message, 140) : null,
      author: commit.author,
      created_at: commit.created_at,
    })),
  };
}

function readAnsweredQuestionsForTickets(db: DatabaseSync, ticketIds: number[]) {
  const result = new Map<number, Array<{ question: string; answer: string }>>();
  if (!ticketIds.length) return result;
  const placeholders = ticketIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT ticket_id, payload FROM ticket_events
       WHERE ticket_id IN (${placeholders}) AND type = 'ticket.question_answered'
       ORDER BY id DESC`,
    )
    .all(...ticketIds) as Array<{ ticket_id: number; payload: string }>;
  for (const row of rows) {
    const list = result.get(row.ticket_id) ?? [];
    if (list.length >= 3) continue;
    try {
      const payload = JSON.parse(row.payload || "{}") as { question?: string; answer?: string };
      list.push({
        question: clampText(payload.question || "", 120),
        answer: clampText(payload.answer || "", 160),
      });
      result.set(row.ticket_id, list);
    } catch {
      /* Ignore malformed event payload. */
    }
  }
  return result;
}

function readCommitSummariesForTickets(db: DatabaseSync, ticketIds: number[]) {
  const result = new Map<number, { count: number; latest: { hash: string; message: string | null } | null }>();
  if (!ticketIds.length) return result;
  const placeholders = ticketIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT ticket_id, commit_hash, message FROM ticket_commits
       WHERE ticket_id IN (${placeholders}) ORDER BY id DESC`,
    )
    .all(...ticketIds) as Array<{ ticket_id: number; commit_hash: string; message: string | null }>;
  for (const row of rows) {
    const existing = result.get(row.ticket_id);
    if (!existing) {
      result.set(row.ticket_id, {
        count: 1,
        latest: { hash: row.commit_hash.slice(0, 12), message: row.message ? clampText(row.message, 100) : null },
      });
    } else {
      existing.count += 1;
    }
  }
  return result;
}

export function collectBranchContext(
  db: DatabaseSync,
  ticket: TicketForBrief,
  options: { includeSiblings?: boolean; includeProgress?: boolean; maxAncestors?: number; maxSiblings?: number } = {},
) {
  const includeSiblings = options.includeSiblings ?? true;
  const maxAncestors = options.maxAncestors ?? 6;
  const maxSiblings = options.maxSiblings ?? 12;
  const summaries = readTicketVersionSummaryMap(db);

  const ancestors: Array<{
    id: number;
    title: string;
    type: string;
    status: string;
    plan_version: number;
    pending_feedback_count: number;
    latest_revision_reason: string | null;
    specification_excerpt: string | null;
    progress_percent?: number | null;
    descendant_total?: number;
    descendant_closed?: number;
  }> = [];
  const visited = new Set<number>([ticket.id]);
  let parentId = ticket.parent_id;
  while (parentId && !visited.has(parentId) && ancestors.length < maxAncestors) {
    visited.add(parentId);
    const row = db
      .prepare(
        `SELECT id, parent_id, title, type, status, specification,
        descendant_progress_percent, descendant_total, descendant_closed FROM tickets WHERE id = ?`,
      )
      .get(parentId) as
      | {
          id: number;
          parent_id: number | null;
          title: string;
          type: string;
          status: string;
          specification: string;
          descendant_progress_percent: number | null;
          descendant_total: number;
          descendant_closed: number;
        }
      | undefined;
    if (!row) break;
    const summary = summaries.get(row.id);
    ancestors.push({
      id: row.id,
      title: row.title,
      type: row.type,
      status: row.status,
      plan_version: summary?.plan_version ?? 0,
      pending_feedback_count: row.status === "closed" ? 0 : (summary?.pending_feedback_count ?? 0),
      latest_revision_reason: summary?.latest_revision_reason ?? null,
      specification_excerpt: excerptText(row.specification, 320),
      ...(options.includeProgress !== false && row.descendant_total
        ? {
            progress_percent: row.descendant_progress_percent,
            descendant_total: row.descendant_total,
            descendant_closed: row.descendant_closed,
          }
        : {}),
    });
    parentId = row.parent_id;
  }

  const childRows = db
    .prepare(
      "SELECT id, title, type, status, user_reviewed FROM tickets WHERE parent_id = ? ORDER BY type, id LIMIT 20",
    )
    .all(ticket.id) as Array<{ id: number; title: string; type: string; status: string; user_reviewed: number }>;
  const children = childRows.map((row) => {
    const summary = summaries.get(row.id);
    return {
      id: row.id,
      title: row.title,
      type: row.type,
      status: row.status,
      user_reviewed: Boolean(row.user_reviewed),
      plan_version: summary?.plan_version ?? 0,
      pending_feedback_count: summary?.pending_feedback_count ?? 0,
      latest_revision_reason: summary?.latest_revision_reason ?? null,
    };
  });

  let siblings: Array<{
    id: number;
    title: string;
    type: string;
    status: string;
    user_reviewed: boolean;
    plan_version: number;
    pending_feedback_count: number;
    latest_revision_reason: string | null;
    branch: string | null;
    commits_count: number;
    latest_commit: { hash: string; message: string | null } | null;
    answered_questions: Array<{ question: string; answer: string }>;
  }> = [];

  if (includeSiblings && ticket.parent_id) {
    const siblingRows = db
      .prepare(
        `SELECT id, title, type, status, user_reviewed, branch
         FROM tickets WHERE parent_id = ? AND id != ?
         ORDER BY updated_at DESC, id DESC LIMIT ?`,
      )
      .all(ticket.parent_id, ticket.id, maxSiblings) as Array<{
      id: number;
      title: string;
      type: string;
      status: string;
      user_reviewed: number;
      branch: string | null;
    }>;
    const siblingIds = siblingRows.map((row) => row.id);
    const answers = readAnsweredQuestionsForTickets(db, siblingIds);
    const commits = readCommitSummariesForTickets(db, siblingIds);
    siblings = siblingRows
      .map((row) => {
        const summary = summaries.get(row.id);
        const commitInfo = commits.get(row.id);
        return {
          id: row.id,
          title: row.title,
          type: row.type,
          status: row.status,
          user_reviewed: Boolean(row.user_reviewed),
          plan_version: summary?.plan_version ?? 0,
          pending_feedback_count: summary?.pending_feedback_count ?? 0,
          latest_revision_reason: summary?.latest_revision_reason ?? null,
          branch: row.branch,
          commits_count: commitInfo?.count ?? 0,
          latest_commit: commitInfo?.latest ?? null,
          answered_questions: answers.get(row.id) ?? [],
        };
      })
      .sort(
        (a, b) =>
          b.pending_feedback_count - a.pending_feedback_count ||
          Number(b.plan_version > 1) - Number(a.plan_version > 1) ||
          b.commits_count - a.commits_count ||
          a.id - b.id,
      );
  }

  return {
    feature_knowledge: collectFeatureKnowledge(db, ticket),
    ancestors,
    children,
    siblings,
    source_evidence: (ticket.source_evidence ?? []).map((item) => ({
      type: item.type,
      url: item.url,
      label: item.label || "",
      description: clampText(item.description || "", 160),
    })),
  };
}
