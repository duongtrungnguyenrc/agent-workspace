import type { BranchHistoryResponse, TicketType } from "../types/kanban.ts";
import type { Tone } from "./styles.ts";
import { reasonTone, reasonTypeLabel } from "./plan-history.ts";

export type BranchLifetimeCategory = "version" | "feedback" | "decision" | "lifecycle" | "delivery";
export type BranchLifetimeFilter = "all" | "decisions" | "versions" | "feedback" | "delivery";

export interface BranchLifetimeReason {
  label: string;
  tone: Tone;
  actor: string;
  text: string;
}

export interface BranchLifetimeSnapshot {
  id: number;
  kind: string;
  content: string;
  createdAt: string;
}

export interface BranchLifetimeEntry {
  id: number;
  ticketId: number;
  ticketTitle: string;
  ticketType: TicketType;
  type: string;
  label: string;
  tone: string;
  category: BranchLifetimeCategory;
  actor: string;
  createdAt: string;
  summary: string;
  payload: Record<string, unknown>;
  versionNumber: number | null;
  versionReasons: BranchLifetimeReason[];
  versionSnapshots: BranchLifetimeSnapshot[];
  addressedInVersion: number | null;
  isPendingFeedback: boolean;
}

export interface BranchLifetimeSummary {
  ticketCount: number;
  totalEvents: number;
  versionCount: number;
  decisionReasonsCount: number;
  pendingFeedbackCount: number;
  approvalCount: number;
  reworkCount: number;
  startAt: string | null;
  endAt: string | null;
}

export function classifyEventCategory(type: string): BranchLifetimeCategory {
  if (type === "ticket.spec_updated" || type === "ticket.plan_updated" || type === "ticket.plan_created") {
    return "version";
  }
  if (
    type === "ticket.user_commented" ||
    type === "ticket.question_answered" ||
    type === "ticket.questions_opened" ||
    type === "ticket.questions_cleared"
  ) {
    return "feedback";
  }
  if (
    type === "ticket.plan_changes_requested" ||
    type === "ticket.approved" ||
    type === "ticket.approval_invalidated" ||
    type === "ticket.local_review_changes_requested" ||
    type === "ticket.local_review_confirmed" ||
    type === "ticket.local_review_requested" ||
    type === "ticket.local_review_skipped"
  ) {
    return "decision";
  }
  if (type === "ticket.commit_added" || type === "ticket.pr_updated" || type === "ticket.pipeline_updated") {
    return "delivery";
  }
  return "lifecycle";
}

function defaultLabel(type: string): string {
  const plain = type
    .replace(/^ticket\./, "")
    .replaceAll("_", " ")
    .replaceAll(".", " ");
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

function defaultTone(type: string): string {
  if (type === "ticket.deleted" || type === "ticket.approval_invalidated") return "rose";
  if (
    type === "ticket.created" ||
    type === "ticket.approved" ||
    type === "ticket.closed" ||
    type === "ticket.auto_closed" ||
    type === "ticket.local_review_confirmed"
  ) {
    return "emerald";
  }
  if (
    type === "ticket.plan_changes_requested" ||
    type === "ticket.local_review_requested" ||
    type === "ticket.local_review_changes_requested" ||
    type === "ticket.local_review_skipped"
  ) {
    return "orange";
  }
  if (type === "ticket.questions_opened" || type === "ticket.question_answered" || type === "ticket.user_commented") {
    return "amber";
  }
  if (type === "ticket.review_requested" || type === "ticket.pr_updated" || type === "ticket.pipeline_updated") {
    return "orange";
  }
  if (type === "ticket.status_changed" || type === "ticket.auto_reopened" || type === "ticket.implementation_started")
    return "sky";
  return "violet";
}

function payloadText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function defaultSummary(payload: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof payload.version === "number") parts.push(`Version v${payload.version}`);
  const rationale = payloadText(payload.rationale);
  if (rationale) parts.push(`Reason: ${rationale}`);
  const comment = payloadText(payload.comment);
  if (comment) parts.push(comment);
  const question = payloadText(payload.question);
  const answer = payloadText(payload.answer);
  if (question && answer) parts.push(`Q: ${question} -> A: ${answer}`);
  else if (answer) parts.push(answer);
  const description = payloadText(payload.description);
  if (description && description !== comment) parts.push(description);
  const commit = payloadText(payload.commit_hash);
  if (commit) parts.push(`Commit ${commit.slice(0, 12)}`);
  return parts.join(" · ");
}

export function buildBranchLifetime(
  data: BranchHistoryResponse,
  options: {
    filter?: BranchLifetimeFilter;
    ticketId?: number | null;
    order?: "asc" | "desc";
    formatLabel?: (type: string) => string;
    formatTone?: (type: string) => string;
    formatSummary?: (type: string, payload: Record<string, unknown>) => string;
  } = {},
) {
  const filter = options.filter ?? "all";
  const ticketId = options.ticketId ?? null;
  const order = options.order ?? "asc";
  const formatLabel = options.formatLabel ?? defaultLabel;
  const formatTone = options.formatTone ?? defaultTone;
  const formatSummary = options.formatSummary ?? ((_type, payload) => defaultSummary(payload));

  const versionById = new Map<
    number,
    { version: number; reasons: BranchLifetimeReason[]; snapshots: BranchLifetimeSnapshot[] }
  >();
  const versionByTicketAndNumber = new Map<
    string,
    { version: number; reasons: BranchLifetimeReason[]; snapshots: BranchLifetimeSnapshot[] }
  >();
  const addressedEventVersion = new Map<number, number>();
  const pendingEventIds = new Set<number>();

  let versionCount = 0;
  let decisionReasonsCount = 0;
  let pendingFeedbackCount = 0;

  for (const ticket of data.tickets) {
    versionCount += ticket.plan_history.length;
    pendingFeedbackCount += ticket.status === "closed" ? 0 : ticket.pending_feedback.length;
    const revisionsById = new Map((ticket.revisions ?? []).map((rev) => [rev.id, rev]));
    for (const entry of ticket.plan_history) {
      const reasons: BranchLifetimeReason[] = entry.reasons.map((reason) => ({
        label: reasonTypeLabel(reason.type),
        tone: reasonTone(reason.type),
        actor: reason.actor,
        text: reason.text,
      }));
      const snapshots: BranchLifetimeSnapshot[] = entry.revision_ids.flatMap((revId) => {
        const rev = revisionsById.get(revId);
        return rev ? [{ id: rev.id, kind: rev.kind, content: rev.content, createdAt: rev.created_at }] : [];
      });
      if (!snapshots.length && ticket.revisions?.length) {
        for (const rev of ticket.revisions) {
          if (rev.version_id === entry.id) {
            snapshots.push({ id: rev.id, kind: rev.kind, content: rev.content, createdAt: rev.created_at });
          }
        }
      }
      decisionReasonsCount += reasons.length;
      const mapped = { version: entry.version, reasons, snapshots };
      versionById.set(entry.id, mapped);
      versionByTicketAndNumber.set(`${ticket.id}:${entry.version}`, mapped);
      for (const reason of entry.reasons) {
        if (reason.event_id !== null) addressedEventVersion.set(reason.event_id, entry.version);
      }
    }
    for (const item of ticket.status === "closed" ? [] : ticket.pending_feedback) {
      pendingEventIds.add(item.event_id);
    }
  }

  let approvalCount = 0;
  let reworkCount = 0;
  const chronological = [...data.events].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);

  const allEntries: BranchLifetimeEntry[] = chronological.map((event) => {
    if (event.type === "ticket.approved") approvalCount += 1;
    if (
      event.type === "ticket.plan_changes_requested" ||
      event.type === "ticket.local_review_changes_requested" ||
      event.type === "ticket.approval_invalidated"
    ) {
      reworkCount += 1;
    }
    const category = classifyEventCategory(event.type);
    const versionId = typeof event.payload.version_id === "number" ? event.payload.version_id : null;
    const versionNum = typeof event.payload.version === "number" ? event.payload.version : null;
    const versionInfo =
      category === "version"
        ? ((versionId !== null ? versionById.get(versionId) : undefined) ??
          (versionNum !== null ? versionByTicketAndNumber.get(`${event.ticket_id}:${versionNum}`) : undefined))
        : undefined;
    return {
      id: event.id,
      ticketId: event.ticket_id,
      ticketTitle: event.ticket_title,
      ticketType: event.ticket_type,
      type: event.type,
      label: formatLabel(event.type),
      tone: formatTone(event.type),
      category,
      actor: event.actor,
      createdAt: event.created_at,
      summary: formatSummary(event.type, event.payload),
      payload: event.payload,
      versionNumber: versionInfo?.version ?? versionNum,
      versionReasons: versionInfo?.reasons ?? [],
      versionSnapshots: versionInfo?.snapshots ?? [],
      addressedInVersion: addressedEventVersion.get(event.id) ?? null,
      isPendingFeedback: pendingEventIds.has(event.id),
    };
  });

  const summary: BranchLifetimeSummary = {
    ticketCount: data.tickets.length,
    totalEvents: allEntries.length,
    versionCount,
    decisionReasonsCount,
    pendingFeedbackCount,
    approvalCount,
    reworkCount,
    startAt: allEntries[0]?.createdAt ?? null,
    endAt: allEntries.at(-1)?.createdAt ?? null,
  };

  const filtered = allEntries.filter((entry) => {
    if (ticketId !== null && entry.ticketId !== ticketId) return false;
    if (filter === "all") return true;
    if (filter === "decisions") {
      return (
        entry.category === "decision" ||
        entry.category === "feedback" ||
        (entry.category === "version" && entry.versionReasons.length > 0)
      );
    }
    if (filter === "versions") return entry.category === "version";
    if (filter === "feedback") {
      return (
        entry.category === "feedback" ||
        entry.type === "ticket.plan_changes_requested" ||
        entry.type === "ticket.local_review_changes_requested"
      );
    }
    return entry.category === "delivery";
  });

  return {
    summary,
    tickets: data.tickets,
    entries: order === "desc" ? filtered.reverse() : filtered,
  };
}
