import type { PendingFeedbackItem, PlanVersionEntry, PlanVersionReason, TicketRevision } from "../types/kanban";
import type { Tone } from "./styles";

export function reasonTypeLabel(type: string): string {
  switch (type) {
    case "ticket.plan_changes_requested":
      return "Plan changes requested";
    case "ticket.user_commented":
      return "User comment";
    case "ticket.question_answered":
      return "Question answered";
    case "ticket.local_review_changes_requested":
      return "Local review feedback";
    case "agent.rationale":
      return "Agent rationale";
    default:
      return type.replace(/^ticket\./, "").replaceAll("_", " ");
  }
}

export function reasonTone(type: string): Tone {
  if (type === "ticket.plan_changes_requested" || type === "ticket.local_review_changes_requested") {
    return "orange";
  }
  if (type === "ticket.user_commented" || type === "ticket.question_answered") {
    return "amber";
  }
  return "violet";
}

export function formatVersionBadge(planVersion?: number, pendingFeedbackCount?: number) {
  const version = planVersion ?? 0;
  const pending = pendingFeedbackCount ?? 0;
  return {
    versionLabel: version > 0 ? `v${version}` : null,
    pendingLabel: pending > 0 ? `${pending} feedback` : null,
    isRevised: version > 1,
    hasPending: pending > 0,
  };
}

export interface PlanTimelineReason extends PlanVersionReason {
  label: string;
  tone: Tone;
}

export interface PlanTimelinePendingItem extends PendingFeedbackItem {
  label: string;
  tone: Tone;
}

export interface PlanTimelineEntry extends PlanVersionEntry {
  displayReasons: PlanTimelineReason[];
  fallbackMessage: string | null;
}

export function buildPlanTimeline(
  history: readonly PlanVersionEntry[] = [],
  pending: readonly PendingFeedbackItem[] = [],
): { pending: PlanTimelinePendingItem[]; versions: PlanTimelineEntry[] } {
  const pendingItems: PlanTimelinePendingItem[] = pending.map((item) => ({
    ...item,
    label: reasonTypeLabel(item.type),
    tone: reasonTone(item.type),
  }));
  const versions: PlanTimelineEntry[] = [...history]
    .sort((a, b) => b.version - a.version)
    .map((entry) => ({
      ...entry,
      displayReasons: entry.reasons.map((reason) => ({
        ...reason,
        label: reasonTypeLabel(reason.type),
        tone: reasonTone(reason.type),
      })),
      fallbackMessage: entry.legacy_untracked ? "Recorded before revision reasons" : null,
    }));
  return { pending: pendingItems, versions };
}

export function buildRevisionComparisons(revisions: readonly TicketRevision[]) {
  const previousByDocument = new Map<string, TicketRevision>();
  const comparisons = [...revisions]
    .sort((a, b) => a.id - b.id)
    .map((revision) => {
      const key = JSON.stringify([revision.ticket_id, revision.kind]);
      const previous = previousByDocument.get(key);
      previousByDocument.set(key, revision);
      return { revision, previous, key };
    });
  return comparisons.reverse().map(({ key, ...comparison }) => ({
    ...comparison,
    latest: previousByDocument.get(key) === comparison.revision,
  }));
}

interface RevisionDiffLine {
  kind: "context" | "removed" | "added";
  text: string;
  oldLine: number | null;
  newLine: number | null;
  noTrailingNewline: boolean;
}

export function buildRevisionDiff(previous: string, current: string): RevisionDiffLine[][] {
  if (previous === current) return [];
  const before = previous.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const after = current.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let prefix = 0;
  while (prefix < before.length && before[prefix] === after[prefix]) prefix++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > prefix && newEnd > prefix && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const height = oldEnd - prefix + 1;
  const width = newEnd - prefix + 1;
  // Bound browser memory for large rewrites. The unmatched middle becomes a single replacement.
  const lengths = height * width <= 2_000_000 ? new Uint32Array(height * width) : null;
  if (lengths && height > 1 && width > 1) {
    for (let row = height - 2; row >= 0; row--) {
      for (let column = width - 2; column >= 0; column--) {
        const index = row * width + column;
        lengths[index] =
          before[prefix + row] === after[prefix + column]
            ? lengths[index + width + 1] + 1
            : Math.max(lengths[index + width], lengths[index + 1]);
      }
    }
  }

  const lines: RevisionDiffLine[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  function append(kind: RevisionDiffLine["kind"]) {
    const oldLine = kind === "added" ? null : ++oldIndex;
    const newLine = kind === "removed" ? null : ++newIndex;
    const value = oldLine === null ? after[newIndex - 1] : before[oldIndex - 1];
    lines.push({ kind, text: value.replace(/\n$/, ""), oldLine, newLine, noTrailingNewline: !value.endsWith("\n") });
  }

  while (oldIndex < prefix) append("context");
  while (oldIndex < oldEnd || newIndex < newEnd) {
    const index = (oldIndex - prefix) * width + newIndex - prefix;
    if (lengths && oldIndex < oldEnd && newIndex < newEnd && before[oldIndex] === after[newIndex]) {
      append("context");
    } else if (oldIndex < oldEnd && (newIndex === newEnd || !lengths || lengths[index + width] >= lengths[index + 1])) {
      append("removed");
    } else {
      append("added");
    }
  }
  while (oldIndex < before.length) append("context");

  const ranges: Array<{ start: number; end: number }> = [];
  lines.forEach((line, index) => {
    if (line.kind === "context") return;
    const start = Math.max(0, index - 3);
    const end = Math.min(lines.length, index + 4);
    const last = ranges.at(-1);
    if (last && start <= last.end) last.end = end;
    else ranges.push({ start, end });
  });
  return ranges.map(({ start, end }) => lines.slice(start, end));
}
