export const TICKET_TYPES = ["group", "feature", "task", "requirement", "decision", "evidence"] as const;
export type TicketType = (typeof TICKET_TYPES)[number];

export const EVIDENCE_KINDS = [
  "document",
  "qa",
  "change_request",
  "review",
  "verification",
  "source_snapshot",
  "git_snapshot",
] as const;

export const TICKET_PARENT_TYPES: Record<TicketType, readonly TicketType[]> = {
  group: [],
  feature: ["group"],
  task: ["group", "feature"],
  requirement: ["feature"],
  decision: ["feature", "requirement"],
  evidence: ["feature", "task", "requirement", "decision"],
};

export function requiresTicketParent(type: TicketType) {
  return type !== "group" && type !== "task";
}
