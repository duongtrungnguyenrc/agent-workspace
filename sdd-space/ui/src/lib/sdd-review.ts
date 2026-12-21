import type { z } from "zod";
import type {
  workflowNotificationPage,
  WorkflowNotificationKey,
  WorkflowNotification,
} from "../../../sdd/contracts/workflow-notifications.ts";
import type {
  runReview,
  runEvidence,
  priorDraft,
  reviewInbox,
  workItemInspection,
  historicalContext,
} from "../../../sdd/contracts/local-api.ts";
import type { inspectedSource } from "../../../sdd/contracts/sources.ts";
import type {
  sourceChangeAttention,
  sourceChangeDecision,
  sourceChangeFilter,
  sourceChangePage,
  sourceChangeReview,
} from "../../../sdd/contracts/source-changes.ts";
import type {
  knowledgeOverviewResult,
  knowledgeProposalItem,
  knowledgeProposalList,
  knowledgeRetrievalInput,
  knowledgeRetrievalResult,
  resolveKnowledgeProposal,
} from "../../../sdd/contracts/knowledge.ts";
import type { revisionRef } from "../../../sdd/contracts/v0.ts";
import type {
  workflowAnswer,
  workflowConflictFeedback,
  workflowTimeline,
  workflowRunView,
} from "../../../sdd/contracts/workflow-runtime.ts";

export type SddNotificationPage = z.output<typeof workflowNotificationPage>;
export type SddNotification = WorkflowNotification;
export type SddReview = z.output<typeof runReview>;
export type SddInbox = z.output<typeof reviewInbox>;
export type SddTimeline = z.output<typeof workflowTimeline>;
export type DraftComparison = z.output<typeof priorDraft>;
export type EvidenceView = z.output<typeof runEvidence>;
export type SourceView = z.output<typeof inspectedSource>;
export type WorkItemInspection = z.output<typeof workItemInspection>;
export type SddRef = z.output<typeof revisionRef>;
export type ReviewAnswer = z.input<typeof workflowAnswer>;
export type ConflictFeedback = z.input<typeof workflowConflictFeedback>;
export type KnowledgeQuery = z.input<typeof knowledgeRetrievalInput>;
export type KnowledgeResults = z.output<typeof knowledgeRetrievalResult>;
export type KnowledgeOverview = z.output<typeof knowledgeOverviewResult>;
export type KnowledgeProposalList = z.output<typeof knowledgeProposalList>;
export type KnowledgeProposalItem = z.output<typeof knowledgeProposalItem>;
export type ResolveKnowledgeProposal = z.input<typeof resolveKnowledgeProposal>;
export type SourceChangePage = z.output<typeof sourceChangePage>;
export type SourceChange = z.output<typeof sourceChangeReview>;
export type HistoricalContext = z.output<typeof historicalContext>;
export type ChangeDecision = z.input<typeof sourceChangeDecision>;
export type ChangeFilter = z.output<typeof sourceChangeFilter>;

export function workItemHref(ref: SddRef) {
  return (
    "/sdd/runs?" +
    new URLSearchParams({
      item: ref.id,
      revision: String(ref.revision),
      hash: ref.contentHash,
    })
  );
}

export function reviewClient() {
  const base = "/api/sdd/v0/workspace";
  async function request<T>(path: string, signal?: AbortSignal, body?: unknown): Promise<T> {
    const response = await fetch(base + path, {
      signal,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 401) window.dispatchEvent(new Event("sdd-space:unauthorized"));
      throw new Error(result?.error?.message ?? result?.error ?? `SDD request failed (HTTP ${response.status})`);
    }
    if (!result) throw new Error("SDD returned an empty response");
    return result as T;
  }

  return {
    status: (signal: AbortSignal) => request<{ projectId: string; actorId: string }>("", signal),
    notifications: (signal: AbortSignal, offset = 0) =>
      request<SddNotificationPage>(`/notifications?offset=${offset}`, signal),
    acknowledgeNotification: (key: WorkflowNotificationKey) =>
      request<WorkflowNotification>("/notifications/acknowledge", undefined, key),
    workItem: (ref: SddRef, signal: AbortSignal) => request<WorkItemInspection>("/work-items/inspect", signal, ref),
    inbox: (signal: AbortSignal, offset = 0) => request<SddInbox>(`/reviews?offset=${offset}`, signal),
    changes: (signal: AbortSignal, offset: number, filter: ChangeFilter) =>
      request<SourceChangePage>(`/changes?offset=${offset}&filter=${filter}`, signal),
    changeAttention: (signal: AbortSignal) =>
      request<z.output<typeof sourceChangeAttention>>("/changes/attention", signal),
    reviewChange: (id: string, decision: ChangeDecision) =>
      request<SourceChange>(`/changes/${encodeURIComponent(id)}/resolve`, undefined, decision),
    replayContext: (runId: string, ref: SddRef) =>
      request<HistoricalContext>(`/runs/${encodeURIComponent(runId)}/context/replay`, undefined, ref),
    retrieve: (query: KnowledgeQuery, signal: AbortSignal) =>
      request<KnowledgeResults>("/knowledge/retrieve", signal, query),
    knowledgeOverview: (signal: AbortSignal) => request<KnowledgeOverview>("/knowledge/overview", signal),
    knowledgeProposals: (signal: AbortSignal) => request<KnowledgeProposalList>("/knowledge/proposals", signal),
    resolveKnowledgeProposal: (body: ResolveKnowledgeProposal) =>
      request<KnowledgeProposalItem>("/knowledge/proposals/resolve", undefined, body),
    review: (id: string, signal: AbortSignal) => request<SddReview>(`/runs/${encodeURIComponent(id)}/review`, signal),
    timeline: (id: string, signal: AbortSignal, after = 0) =>
      request<SddTimeline>(`/runs/${encodeURIComponent(id)}?after=${after}`, signal),
    priorDraft: (runId: string, draftId: string) =>
      request<DraftComparison>(`/runs/${encodeURIComponent(runId)}/drafts/${encodeURIComponent(draftId)}/prior`),
    evidence: (runId: string, evidenceId: string) =>
      request<EvidenceView>(`/runs/${encodeURIComponent(runId)}/evidence/${encodeURIComponent(evidenceId)}`),
    source: (ref: SddRef, signal?: AbortSignal) => request<SourceView>("/sources/inspect", signal, ref),
    answer: (id: string, body: ReviewAnswer) =>
      request<z.output<typeof workflowRunView>>(`/runs/${encodeURIComponent(id)}/answer`, undefined, body),
    conflictFeedback: (id: string, body: ConflictFeedback) =>
      request<z.output<typeof workflowRunView>>(`/runs/${encodeURIComponent(id)}/conflict-feedback`, undefined, body),
  };
}

export type ReviewClient = ReturnType<typeof reviewClient>;

const states: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  waiting_human: "Waiting for review",
  held: "Held",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function runState(state: string) {
  return states[state] ?? state;
}
