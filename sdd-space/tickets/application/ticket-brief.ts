import type { DatabaseSync } from "node:sqlite";
import { assembleBudgetedBrief } from "./context/byte-budget.ts";
import { collectBranchContext, collectCurrentTask, collectGates, type TicketForBrief } from "./context/collectors.ts";

export interface KnowledgeContextPayload {
  linked_projects: string[];
  confirmed: Array<{
    project_id: string;
    ref: { id: string; revision: number; contentHash: string };
    kind: string;
    name?: string;
    statement?: string;
    epistemicStatus: string;
    freshness: string;
    source_link: string;
    provenance: Array<{ locator: string; snapshot: { id: string; revision: number; contentHash: string } }>;
  }>;
  inferred: Array<{
    project_id: string;
    ref: { id: string; revision: number; contentHash: string };
    kind: string;
    name?: string;
    statement?: string;
    epistemicStatus: string;
    freshness: string;
    source_link: string;
  }>;
  stale_warnings: Array<{
    project_id: string;
    ref: { id: string; revision: number; contentHash: string };
    kind: string;
    name?: string;
    reason: string;
    freshness: "stale";
  }>;
  candidate_links: Array<{
    project_id: string;
    entity_id: string;
    kind: string;
    name: string;
    match_reason: string;
    link_status: "candidate";
  }>;
}

export const EMPTY_KNOWLEDGE_CONTEXT: KnowledgeContextPayload = {
  linked_projects: [],
  confirmed: [],
  inferred: [],
  stale_warnings: [],
  candidate_links: [],
};

export function buildTicketBrief(
  db: DatabaseSync,
  ticket: TicketForBrief,
  options: {
    max_bytes?: number;
    include_siblings?: boolean;
    include_progress?: boolean;
    include_kg?: boolean;
    knowledgeCollector?: (db: DatabaseSync, ticket: TicketForBrief, ancestorIds: number[]) => KnowledgeContextPayload;
  } = {},
) {
  const gates = collectGates(ticket);
  const currentTask = collectCurrentTask(ticket, options.include_progress !== false);
  const branchContext = collectBranchContext(db, ticket, {
    includeSiblings: options.include_siblings ?? true,
    includeProgress: options.include_progress,
  });
  const knowledge =
    options.include_kg !== false && options.knowledgeCollector
      ? options.knowledgeCollector(
          db,
          ticket,
          branchContext.ancestors.map((ancestor) => ancestor.id),
        )
      : EMPTY_KNOWLEDGE_CONTEXT;

  return assembleBudgetedBrief({
    ticketId: ticket.id,
    maxBytes: options.max_bytes,
    gates,
    currentTask,
    branchContext,
    knowledge,
  });
}
