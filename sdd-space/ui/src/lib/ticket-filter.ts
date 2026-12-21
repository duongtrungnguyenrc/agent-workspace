import type { ReviewFilter, TicketKind, TicketListItem, TicketStatus, TicketType } from "../types/kanban.ts";

export interface TicketFilterCriteria {
  query: string;
  types: readonly TicketType[];
  kinds: readonly TicketKind[];
  statuses: readonly TicketStatus[];
  reviews: readonly ReviewFilter[];
}

export function buildTicketSearchIndex(tickets: readonly TicketListItem[]): Map<number, string> {
  const index = new Map<number, string>();
  for (const ticket of tickets) {
    index.set(
      ticket.id,
      [
        `sdd-${ticket.id}`,
        ticket.title,
        ticket.type,
        ticket.kind,
        ticket.status,
        ticket.branch,
        ticket.pr_url,
        ticket.pr_number,
        ticket.pr_status,
        ticket.pipeline_status,
        ticket.pipeline_url,
        ticket.action_items,
        ticket.user_comments,
        ticket.open_questions,
        ticket.specification,
        ticket.execution_plan,
        ticket.source_type,
        ticket.source_id,
      ]
        .join(" ")
        .toLowerCase(),
    );
  }
  return index;
}

export function filterTickets(
  tickets: readonly TicketListItem[],
  searchIndex: ReadonlyMap<number, string>,
  criteria: TicketFilterCriteria,
): TicketListItem[] {
  const normalizedQuery = criteria.query.trim().toLowerCase();
  const typeSet = criteria.types.length ? new Set(criteria.types) : null;
  const kindSet = criteria.kinds.length ? new Set(criteria.kinds) : null;
  const statusSet = criteria.statuses.length ? new Set(criteria.statuses) : null;
  const reviewSet = criteria.reviews.length ? new Set(criteria.reviews) : null;

  if (!normalizedQuery && !typeSet && !kindSet && !statusSet && !reviewSet) {
    return tickets as TicketListItem[];
  }

  return tickets.filter((ticket) => {
    if (normalizedQuery) {
      const haystack = searchIndex.get(ticket.id) ?? "";
      if (!haystack.includes(normalizedQuery)) return false;
    }
    if (typeSet && !typeSet.has(ticket.type)) return false;
    if (kindSet && (!ticket.kind || !kindSet.has(ticket.kind))) return false;
    if (statusSet && !statusSet.has(ticket.status)) return false;
    if (reviewSet) {
      const reviewState: ReviewFilter = ticket.user_reviewed ? "approved" : "pending";
      if (!reviewSet.has(reviewState)) return false;
    }
    return true;
  });
}
