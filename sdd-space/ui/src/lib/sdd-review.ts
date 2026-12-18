import type { z } from "zod";
import type { workflowNotificationPage, WorkflowNotificationKey, WorkflowNotification } from "../../../sdd/contracts/workflow-notifications.ts";
import type {
  runReview,
  runEvidence,
  priorDraft,
  reviewInbox,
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
  knowledgeGraphResult,
  knowledgeRetrievalInput,
  knowledgeRetrievalResult,
  localGraphInput,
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
export type SddRef = z.output<typeof revisionRef>;
export type ReviewAnswer = z.input<typeof workflowAnswer>;
export type ConflictFeedback = z.input<typeof workflowConflictFeedback>;
export type KnowledgeQuery = z.input<typeof knowledgeRetrievalInput>;
export type KnowledgeResults = z.output<typeof knowledgeRetrievalResult>;
export type KnowledgeRelationships = z.output<typeof knowledgeGraphResult>;
export type SourceChangePage = z.output<typeof sourceChangePage>;
export type SourceChange = z.output<typeof sourceChangeReview>;
export type HistoricalContext = z.output<typeof historicalContext>;
export type ChangeDecision = z.input<typeof sourceChangeDecision>;
export type ChangeFilter = z.output<typeof sourceChangeFilter>;

export function reviewClient(project: string, bearer: string) {
  const base = `/api/sdd/v0/projects/${encodeURIComponent(project)}`;
  async function request<T>(path: string, signal?: AbortSignal, body?: unknown): Promise<T> {
    const response = await fetch(base + path, {
      signal,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error?.message ?? `SDD request failed (HTTP ${response.status})`);
    if (!result) throw new Error("SDD returned an empty response");
    return result as T;
  }

  return {
    notifications: (signal: AbortSignal, offset = 0) => request<SddNotificationPage>(`/notifications?offset=${offset}`, signal),
    acknowledgeNotification: (key: WorkflowNotificationKey) => request<WorkflowNotification>("/notifications/acknowledge", undefined, key),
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
    traverse: (query: z.input<typeof localGraphInput>, signal: AbortSignal) =>
      request<KnowledgeRelationships>("/knowledge/traverse", signal, query),
    review: (id: string, signal: AbortSignal) => request<SddReview>(`/runs/${encodeURIComponent(id)}/review`, signal),
    timeline: (id: string, signal: AbortSignal, after = 0) =>
      request<SddTimeline>(`/runs/${encodeURIComponent(id)}?after=${after}`, signal),
    priorDraft: (runId: string, draftId: string) =>
      request<DraftComparison>(`/runs/${encodeURIComponent(runId)}/drafts/${encodeURIComponent(draftId)}/prior`),
    evidence: (runId: string, evidenceId: string) =>
      request<EvidenceView>(`/runs/${encodeURIComponent(runId)}/evidence/${encodeURIComponent(evidenceId)}`),
    source: (ref: SddRef) => request<SourceView>("/sources/inspect", undefined, ref),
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
