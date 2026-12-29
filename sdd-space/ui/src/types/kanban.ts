export type TicketStatus =
  "open" | "ready_to_implement" | "in_progress" | "hold" | "cancelled" | "in_review" | "ready_to_deliver" | "closed";
export type { TicketType } from "../../../tickets/application/ticket-types";
import type { TicketType } from "../../../tickets/application/ticket-types";
export type TicketKind = "feature" | "bugfix" | "refactor" | "chore" | "docs" | "test";
export type ReviewFilter = "" | "approved" | "pending";
export type GroupBy = "status" | "type" | "kind" | "review" | "branch" | "parent";

export type LocalReviewState = "pending" | "requested" | "changes_requested" | "confirmed" | "skipped";

export interface SourceEvidence {
  type: "link" | "image";
  url: string;
  label?: string;
  description?: string;
}

export type PlanStepStatus = "pending" | "in_progress" | "completed" | "blocked";

export interface PlanStep {
  id: number;
  position: number;
  title: string;
  status: PlanStepStatus;
  detail: string;
  updated_at: string;
}

export interface TicketListItem {
  id: number;
  parent_id: number | null;
  title: string;
  type: TicketType;
  kind: TicketKind | null;
  evidence_kind?: string | null;
  status: TicketStatus;
  user_reviewed: boolean;
  progress_percent: number | null;
  descendant_total?: number;
  descendant_closed?: number;
  raw_requirement: string;
  specification: string;
  execution_plan: string;
  source_type: string | null;
  source_id: string | null;
  source_url: string | null;
  source_snapshot: string;
  source_evidence: SourceEvidence[];
  user_comments: string;
  open_questions: string;
  local_review: LocalReviewState;
  local_review_note: string;
  plan_version?: number;
  pending_feedback_count?: number;
  latest_revision_reason?: string | null;
  latest_pending_feedback?: string | null;
  branch: string | null;
  base_commit: string | null;
  head_commit: string | null;
  pr_url: string | null;
  pr_number: string | null;
  pr_status: string | null;
  pipeline_status: string | null;
  pipeline_url: string | null;
  action_items: string;
  created_at: string;
  updated_at: string;
}

export type TicketSummary = Pick<
  TicketListItem,
  "id" | "parent_id" | "title" | "type" | "kind" | "status" | "user_reviewed"
>;

export interface TicketRevision {
  id: number;
  ticket_id: number;
  version_id?: number | null;
  version?: number | null;
  kind: string;
  content: string;
  created_at: string;
}

export interface PlanVersionReason {
  kind: "feedback" | "rationale";
  event_id: number | null;
  type: string;
  actor: string;
  text: string;
  created_at: string;
}

export interface PlanVersionEntry {
  id: number;
  version: number;
  actor: string;
  created_at: string;
  kinds: string[];
  revision_ids: number[];
  approved: boolean;
  rationale: string | null;
  reasons: PlanVersionReason[];
  legacy_untracked: boolean;
}

export interface PendingFeedbackItem {
  event_id: number;
  type: string;
  actor: string;
  text: string;
  created_at: string;
}

export interface TicketCommit {
  id: number;
  ticket_id: number;
  commit_hash: string;
  parent_hash: string | null;
  branch: string | null;
  message: string | null;
  author: string | null;
  url: string | null;
  created_at: string;
}

export interface TicketEvent {
  id: number;
  ticket_id: number;
  type: string;
  actor: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface ActivityEvent extends TicketEvent {
  ticket_exists: boolean;
  ticket_title: string | null;
  ticket_type: TicketType | null;
  ticket_kind: TicketKind | null;
  ticket_status: TicketStatus | null;
}

export interface ActivityCollection {
  events: ActivityEvent[];
  has_more: boolean;
  next_cursor: number | null;
}

export interface TicketChangeEvent extends ActivityEvent {
  source: "api" | "sqlite";
  updated_at: string;
}

export interface DeleteResult {
  deleted: true;
  ticket_id: number;
  deleted_tickets: TicketSummary[];
}

interface TicketKnowledgeCitation {
  ticket_id: number;
  revision: number;
  revision_id: number;
}

export interface TicketDetail extends TicketListItem {
  parent: TicketSummary | null;
  children: TicketSummary[];
  revisions: TicketRevision[];
  knowledge_revisions?: Array<
    TicketKnowledgeCitation & {
      actor: string;
      created_at: string;
      current: boolean;
    }
  >;
  revision_links?: Array<{
    id: number;
    link_type: string;
    from: TicketKnowledgeCitation & { stale: boolean };
    to: TicketKnowledgeCitation & { stale: boolean };
  }>;
  review_verification_event_id?: number | null;
  local_review_candidate?: { verification_event_id: number; commit: string } | null;
  commits: TicketCommit[];
  plan_steps: PlanStep[];
  events: TicketEvent[];
  plan_history?: PlanVersionEntry[];
  pending_feedback?: PendingFeedbackItem[];
}

export interface TicketCollection {
  statuses: TicketStatus[];
  types: TicketType[];
  kinds: TicketKind[];
  tickets: TicketListItem[];
}

export interface BranchHistoryTicket {
  id: number;
  parent_id: number | null;
  title: string;
  type: TicketType;
  kind: TicketKind | null;
  status: TicketStatus;
  user_reviewed: boolean;
  plan_version: number;
  pending_feedback_count: number;
  created_at: string;
  updated_at: string;
  plan_history: PlanVersionEntry[];
  pending_feedback: PendingFeedbackItem[];
  revisions?: TicketRevision[];
}

export interface BranchHistoryEvent extends TicketEvent {
  ticket_title: string;
  ticket_type: TicketType;
}

export interface BranchHistoryResponse {
  tickets: BranchHistoryTicket[];
  events: BranchHistoryEvent[];
}
