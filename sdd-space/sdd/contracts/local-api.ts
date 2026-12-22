import { policyAudit, workflowPolicyPreview } from "./policy.ts";
import { workflowNotification, workflowNotificationKey, workflowNotificationPage } from "./workflow-notifications.ts";
import { conflictFeedbackReport, conflictFeedbackReportInput } from "./conflict-feedback-report.ts";
import { inspectedSource, manualSourceInput, sourceImportResult } from "./sources.ts";
import { artifactRecord, evidenceRecord, inspectEvidenceInput } from "./artifacts.ts";
import { z } from "zod";
import {
  agentTicket,
  approveAgentTicketInput,
  claim,
  contextBundle,
  entity,
  executableTicket,
  id,
  revision,
  revisionRef,
  workItemInput,
} from "./v0.ts";
import {
  confirmKnowledgeClaim,
  confirmDecisionLink,
  knowledgeRelationship,
  knowledgeGraphResult,
  knowledgeLookupInput,
  knowledgeOverviewResult,
  knowledgeProposalItem,
  knowledgeProposalList,
  knowledgeRetrievalInput,
  knowledgeRetrievalResult,
  knowledgeSearchResult,
  localGraphInput,
  proposeKnowledgeClaim,
  proposeKnowledgeLink,
  resolveKnowledgeProposal,
} from "./knowledge.ts";
import { projectConfigBundle } from "./project-config.ts";
import { conflictCandidateReview } from "./conflict-candidates.ts";
import { verificationCheckResult } from "./verification.ts";
import { waiverSummary } from "./invariant-waivers.ts";
import {
  sourceChangeDecision,
  sourceChangeAttention,
  sourceChangeFilter,
  sourceChangePage,
  sourceChangeReview,
} from "./source-changes.ts";
import {
  startWorkflowInput,
  workflowAnswer,
  workflowCheckpoint,
  workflowConflictFeedback,
  workflowRunView,
  workflowTimeline,
} from "./workflow-runtime.ts";

export const localProjectApi = "/api/sdd/v0/projects";
export const localWorkspaceApi = "/api/sdd/v0/workspace";
export const localActivateInput = z.strictObject({
  reference: revisionRef,
  expected: revisionRef,
});
export const localWorkItemInput = workItemInput.extend({
  id,
  description: workItemInput.shape.description.max(20_000),
  sources: z.array(revisionRef).max(100).default([]),
});
export const localDraftInput = z.strictObject({
  id,
  revision,
  proposal: agentTicket.omit({ ref: true }),
});
export const localRunStart = startWorkflowInput.omit({ projectId: true });
export const localConfigInput = projectConfigBundle;
export const localRunAnswer = workflowAnswer;
export const localRunCancel = workflowCheckpoint;
export const historicalContext = z.strictObject({
  runId: id,
  capturedAt: z.iso.datetime(),
  workflow: revisionRef,
  policy: revisionRef,
  context: contextBundle,
  sources: z.array(revisionRef),
  staleSources: z.array(revisionRef),
  reanalysis: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("matched"), asOf: z.iso.datetime() }),
    z.strictObject({ status: z.literal("mismatch"), asOf: z.iso.datetime() }),
    z.strictObject({
      status: z.literal("unavailable"),
      reason: z.enum([
        "legacy_context",
        "capture_limit",
        "unsupported_format",
        "archive_integrity",
        "reanalysis_failed",
      ]),
    }),
  ]),
  uncapturedInputs: z.array(z.string()),
});
export const localReviewQuery = z.strictObject({
  offset: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative().max(10_000)).optional(),
});
export const localChangeQuery = localReviewQuery.extend({
  filter: sourceChangeFilter.default("all"),
});
export const localTimelineQuery = z.strictObject({
  after: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative()).optional(),
});

const referenceResult = z.strictObject({ reference: revisionRef });
const statusResult = z.strictObject({
  projectId: id,
  actorId: id,
  configuration: revisionRef,
  active: revisionRef.nullable(),
});
const workItemResult = entity.extend({
  kind: z.literal("work_item"),
  description: z.string(),
  sources: z.array(revisionRef).optional(),
});

const reviewAssignment = z.object({
  assignee: id.optional(),
  deadline: z.iso.datetime().optional(),
  expired: z.boolean(),
});
export const boardStage = z.enum([
  "inbox",
  "analyzing",
  "needs_approval",
  "ready",
  "executing",
  "review_delivery",
  "done",
  "blocked",
  "failed",
  "cancelled",
]);
const reviewRunTitle = z.object({
  run: workflowRunView,
  title: z.string(),
  stage: boardStage,
  assignment: reviewAssignment.optional(),
});
export const reviewInbox = z.object({
  runs: z.array(reviewRunTitle).max(100),
  unstarted: z
    .array(
      z.object({
        ref: revisionRef,
        title: z.string(),
        description: z.string().optional(),
        sourceCount: z.int().nonnegative(),
      }),
    )
    .max(100),
  hasMore: z.boolean(),
});
export const workItemInspection = z.object({
  item: entity.extend({
    description: z.string().optional(),
    sources: z.array(revisionRef).optional(),
  }),
  runs: z.array(workflowRunView.pick({ id: true, state: true })),
});
export const runReview = z.object({
  run: workflowRunView,
  item: entity.extend({
    description: z.string().optional(),
    sources: z.array(revisionRef).optional(),
  }),
  action: id,
  requiredRole: z.enum(["approver", "delivery_approver"]),
  assignment: reviewAssignment.optional(),
  canAnswer: z.boolean(),
  requiresTicket: z.boolean(),
  executable: revisionRef.optional(),
  context: contextBundle.nullable(),
  contextReady: z.boolean(),
  conflictCandidates: conflictCandidateReview.optional(),
  commitApprovalPending: z.boolean().optional(),
  drafts: z.array(agentTicket).max(20),
});

export const priorDraft = z.object({
  current: revisionRef,
  prior: agentTicket,
});

export const runEvidence = evidenceRecord.extend({
  checks: z
    .array(
      verificationCheckResult.extend({
        findingCount: z.int().nonnegative(),
      }),
    )
    .max(16)
    .optional(),
  compliance: z
    .array(
      z.object({
        invariant: revisionRef,
        severity: z.enum(["required", "advisory"]),
        state: z.enum(["passed", "failed", "unknown", "waived", "not_applicable"]),
        evidenceId: id.optional(),
        waiver: waiverSummary.optional(),
      }),
    )
    .optional(),
});

const count = z.int().nonnegative();
const localDiagnostics = z.strictObject({
  observedAt: z.iso.datetime(),
  workflow: z.strictObject({
    queued: count,
    running: count,
    waitingHuman: count,
    held: count,
    expiredLeases: count,
    oldestRunnableAt: z.iso.datetime().nullable(),
  }),
  capturedContext: z.strictObject({ missing: count, conflicted: count }),
});

export const localRoutes = {
  diagnostics: {
    method: "get",
    path: "/:projectId/diagnostics",
    output: localDiagnostics,
  },
  importSource: {
    method: "post",
    path: "/:projectId/sources/import",
    body: manualSourceInput,
    output: sourceImportResult,
  },
  inspectSource: {
    method: "post",
    path: "/:projectId/sources/inspect",
    body: revisionRef,
    output: inspectedSource,
  },
  listSourceChanges: {
    method: "get",
    path: "/:projectId/changes",
    output: sourceChangePage,
  },
  workflowNotifications: {
    method: "get",
    path: "/:projectId/notifications",
    output: workflowNotificationPage,
  },
  acknowledgeWorkflowNotification: {
    method: "post",
    path: "/:projectId/notifications/acknowledge",
    body: workflowNotificationKey,
    output: workflowNotification,
  },
  conflictFeedbackReport: {
    method: "post",
    path: "/:projectId/conflict-feedback/report",
    body: conflictFeedbackReportInput,
    output: conflictFeedbackReport,
  },
  sourceChangeAttention: {
    method: "get",
    path: "/:projectId/changes/attention",
    output: sourceChangeAttention,
  },
  resolveSourceChange: {
    method: "post",
    path: "/:projectId/changes/:changeId/resolve",
    body: sourceChangeDecision,
    output: sourceChangeReview,
  },
  inspectArtifact: {
    method: "post",
    path: "/:projectId/artifacts/inspect",
    body: revisionRef,
    output: artifactRecord,
  },
  verifyEvidence: {
    method: "post",
    path: "/:projectId/evidence/verify",
    body: inspectEvidenceInput,
    output: evidenceRecord,
  },

  confirmClaim: {
    method: "post",
    path: "/:projectId/knowledge/claims/confirm",
    body: confirmKnowledgeClaim,
    output: claim,
  },
  confirmDecisionLink: {
    method: "post",
    path: "/:projectId/knowledge/decision-links/confirm",
    body: confirmDecisionLink,
    output: knowledgeRelationship,
  },
  searchKnowledge: {
    method: "get",
    path: "/:projectId/knowledge/entities",
    output: knowledgeSearchResult,
  },
  retrieveKnowledge: {
    method: "post",
    path: "/:projectId/knowledge/retrieve",
    body: knowledgeRetrievalInput,
    output: knowledgeRetrievalResult,
  },
  lookupKnowledge: {
    method: "post",
    path: "/:projectId/knowledge/lookup",
    body: knowledgeLookupInput,
    output: knowledgeRetrievalResult.shape.matches.element.nullable(),
  },
  proposeClaim: {
    method: "post",
    path: "/:projectId/knowledge/claims/propose",
    body: proposeKnowledgeClaim,
    output: claim,
  },
  proposeLink: {
    method: "post",
    path: "/:projectId/knowledge/links/propose",
    body: proposeKnowledgeLink,
    output: knowledgeRelationship,
  },
  listKnowledgeProposals: {
    method: "get",
    path: "/:projectId/knowledge/proposals",
    output: knowledgeProposalList,
  },
  resolveKnowledgeProposal: {
    method: "post",
    path: "/:projectId/knowledge/proposals/resolve",
    body: resolveKnowledgeProposal,
    output: knowledgeProposalItem,
  },
  knowledgeOverview: {
    method: "get",
    path: "/:projectId/knowledge/overview",
    output: knowledgeOverviewResult,
  },
  traverseKnowledge: {
    method: "post",
    path: "/:projectId/knowledge/traverse",
    body: localGraphInput,
    output: knowledgeGraphResult,
  },

  status: { method: "get", path: "/:projectId", output: statusResult },
  logout: {
    method: "post",
    path: "/:projectId/session/revoke",
    output: z.strictObject({ revoked: z.literal(true) }),
  },
  stageConfig: {
    method: "post",
    path: "/:projectId/config/revisions",
    body: localConfigInput,
    output: referenceResult,
    large: true,
  },
  activateConfig: {
    method: "post",
    path: "/:projectId/config/activate",
    body: localActivateInput,
    output: referenceResult,
  },
  createWorkItem: {
    method: "post",
    path: "/:projectId/work-items",
    body: localWorkItemInput,
    output: workItemResult,
  },
  stageDraft: {
    method: "post",
    path: "/:projectId/drafts",
    body: localDraftInput,
    output: agentTicket,
  },
  approveDraft: {
    method: "post",
    path: "/:projectId/drafts/approve",
    body: approveAgentTicketInput,
    output: executableTicket,
  },
  inspectWorkItem: {
    method: "post",
    path: "/:projectId/work-items/inspect",
    body: revisionRef,
    output: workItemInspection,
  },
  reviewInbox: {
    method: "get",
    path: "/:projectId/reviews",
    output: reviewInbox,
  },
  inspectRunReview: {
    method: "get",
    path: "/:projectId/runs/:runId/review",
    output: runReview,
  },
  startRun: {
    method: "post",
    path: "/:projectId/runs",
    body: localRunStart,
    output: workflowRunView,
  },
  inspectRun: {
    method: "get",
    path: "/:projectId/runs/:runId",
    output: workflowTimeline,
  },
  inspectPriorDraft: {
    method: "get",
    path: "/:projectId/runs/:runId/drafts/:draftId/prior",
    output: priorDraft,
  },
  inspectRunEvidence: {
    method: "get",
    path: "/:projectId/runs/:runId/evidence/:evidenceId",
    output: runEvidence,
  },
  inspectPolicyAudit: {
    method: "get",
    path: "/:projectId/runs/:runId/policy/decisions",
    output: policyAudit,
  },
  previewRunPolicy: {
    method: "get",
    path: "/:projectId/runs/:runId/policy",
    output: workflowPolicyPreview,
  },
  inspectRunContext: {
    method: "get",
    path: "/:projectId/runs/:runId/context",
    output: contextBundle,
  },
  replayRunContext: {
    method: "post",
    path: "/:projectId/runs/:runId/context/replay",
    body: revisionRef,
    output: historicalContext,
  },
  answerRun: {
    method: "post",
    path: "/:projectId/runs/:runId/answer",
    body: localRunAnswer,
    output: workflowRunView,
  },
  feedbackRunConflict: {
    method: "post",
    path: "/:projectId/runs/:runId/conflict-feedback",
    body: workflowConflictFeedback,
    output: workflowRunView,
  },
  cancelRun: {
    method: "post",
    path: "/:projectId/runs/:runId/cancel",
    body: localRunCancel,
    output: workflowRunView,
  },
} as const;
