import type { PendingFeedbackItem, PlanVersionEntry, PlanVersionReason } from "../types/kanban";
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
