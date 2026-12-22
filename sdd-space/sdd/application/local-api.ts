import type { createKnowledgeAssertionStore } from "../persistence/knowledge-assertions.ts";
import type { createLocalDiagnostics } from "../persistence/local-diagnostics.ts";
import { manualSourceInput } from "../contracts/sources.ts";
import { sourceChangeDecision } from "../contracts/source-changes.ts";
import type { createSourceChanges } from "../persistence/source-changes.ts";
import type { createSourceImports } from "../persistence/source-imports.ts";
import { inspectEvidenceInput } from "../contracts/artifacts.ts";
import type { createArtifacts } from "../persistence/artifacts.ts";
import { z } from "zod";
import { approveAgentTicket, agentTicketHash, approveAgentTicketInput } from "./approve-agent-ticket.ts";
import { hashJson } from "./content-hash.ts";
import { id, agentTicket, revisionRef } from "../contracts/v0.ts";
import { workflowConflictFeedback } from "../contracts/workflow-runtime.ts";
import { workflowNotificationKey, workflowNotificationQuery } from "../contracts/workflow-notifications.ts";
import { conflictFeedbackReportInput } from "../contracts/conflict-feedback-report.ts";
import {
  localActivateInput,
  localConfigInput,
  localDraftInput,
  localReviewQuery,
  localChangeQuery,
  localRunAnswer,
  localRunCancel,
  localRunStart,
  localWorkItemInput,
} from "../contracts/local-api.ts";
import {
  confirmKnowledgeClaim,
  confirmDecisionLink,
  knowledgeLookupInput,
  knowledgeSearchQuery,
  knowledgeRetrievalInput,
  localGraphInput,
  proposeKnowledgeClaim,
  proposeKnowledgeLink,
  resolveKnowledgeProposal,
} from "../contracts/knowledge.ts";
import type { createKnowledgeRetrieval } from "../persistence/knowledge-retrieval.ts";
import type { createKnowledgeGraph } from "../persistence/knowledge-graph.ts";
import type { projectAction } from "./project-authority.ts";
import type { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import type { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import type { createProjectConfigStore } from "../persistence/project-config.ts";
import type { createKnowledgeEntityStore } from "../persistence/knowledge-entities.ts";
import type { createKnowledgeProvenanceStore } from "../persistence/knowledge-provenance.ts";
import type { createWorkflowRuns } from "../persistence/workflow-runs.ts";
import type { createAgentTicketReviewStore } from "../persistence/agent-ticket-reviews.ts";

type LocalCode = "invalid_input" | "unauthenticated" | "forbidden" | "not_found" | "conflict";

export class LocalApiError extends Error {
  readonly code: LocalCode;

  constructor(code: LocalCode, message: string) {
    super(message);
    this.code = code;
  }
}

type Action = z.infer<typeof projectAction>;
type CredentialPrincipal = NonNullable<ReturnType<ReturnType<typeof createLocalHumanCredentials>["authenticate"]>>;
type Principal = Pick<CredentialPrincipal, "kind" | "id" | "projectId">;
type Ref = z.infer<typeof revisionRef>;

function equal(first: Ref, second: Ref) {
  return first.id === second.id && first.revision === second.revision && first.contentHash === second.contentHash;
}

type Dependencies = {
  diagnostics: ReturnType<typeof createLocalDiagnostics>;
  credentials: ReturnType<typeof createLocalHumanCredentials>;
  authority: ReturnType<typeof createLocalProjectAuthority>;
  config: ReturnType<typeof createProjectConfigStore>;
  entities: ReturnType<typeof createKnowledgeEntityStore>;
  assertions: ReturnType<typeof createKnowledgeAssertionStore>;
  provenance: ReturnType<typeof createKnowledgeProvenanceStore>;
  sources: ReturnType<typeof createSourceImports>;
  changes: ReturnType<typeof createSourceChanges>;
  workflow: ReturnType<typeof createWorkflowRuns>;
  graph: ReturnType<typeof createKnowledgeGraph>;
  retrieve: ReturnType<typeof createKnowledgeRetrieval>;
  artifacts: ReturnType<typeof createArtifacts>;
  reviews: ReturnType<typeof createAgentTicketReviewStore>;
};

export function createLocalApi(deps: Dependencies) {
  function access(actor: Principal, project: string, action: Action) {
    if (actor.projectId !== project)
      throw new LocalApiError("forbidden", "Credential is scoped to a different project");
    const permission = deps.authority.authorize(actor.id, project, action);
    if (!permission) throw new LocalApiError("forbidden", "Project permission is required for this action");
    return permission;
  }

  function inspect(actor: Principal, project: string, runId: string, after = 0) {
    access(actor, project, "project.read");
    try {
      return deps.workflow.inspect(actor.id, id.parse(runId), after, project);
    } catch (error) {
      if (error instanceof Error && error.message === "Workflow run is unavailable") {
        throw new LocalApiError("not_found", "Workflow run was not found");
      }
      throw error;
    }
  }

  return {
    authenticate(token: string) {
      return deps.credentials.authenticate(token);
    },
    logout(actor: CredentialPrincipal, project: string) {
      if (actor.projectId !== project) {
        throw new LocalApiError("forbidden", "Credential is scoped to a different project");
      }
      deps.credentials.revoke(actor.credentialId, project, actor.id);
      return { revoked: true };
    },
    status(actor: Principal, project: string) {
      const pins = access(actor, project, "project.read");
      return {
        projectId: project,
        actorId: actor.id,
        configuration: pins.configuration,
        active: deps.config.getActive(project)?.ref ?? null,
      };
    },
    stageConfig(actor: Principal, project: string, input: unknown) {
      access(actor, project, "policy.configure");
      const bundle = localConfigInput.parse(input);
      if (bundle.ref.id !== project || bundle.manifest.project.id !== project) {
        throw new LocalApiError("invalid_input", "Bundle project does not match the route");
      }
      return { reference: deps.config.stage(actor.id, bundle) };
    },
    activateConfig(actor: Principal, project: string, input: unknown) {
      access(actor, project, "policy.configure");
      const request = localActivateInput.parse(input);
      if (request.reference.id !== project) {
        throw new LocalApiError("invalid_input", "Configuration project does not match the route");
      }
      return {
        reference: deps.config.activate(actor.id, request.reference, request.expected),
      };
    },
    diagnostics(actor: Principal, project: string) {
      access(actor, project, "project.read");
      return deps.diagnostics(project);
    },
    importSource(actor: Principal, project: string, input: unknown) {
      access(actor, project, "proposal.prepare");
      return deps.sources.manual(project, manualSourceInput.parse(input));
    },
    inspectSource(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      const result = deps.sources.inspect(project, revisionRef.parse(input));
      if (!result) throw new LocalApiError("not_found", "Source snapshot is unavailable in this project");
      return result;
    },
    listSourceChanges(actor: Principal, project: string, query: unknown) {
      access(actor, project, "project.read");
      const { offset, filter } = localChangeQuery.parse(query);
      return deps.changes.list(project, actor.id, offset ?? 0, filter);
    },
    workflowNotifications(actor: Principal, project: string, query: unknown) {
      access(actor, project, "project.read");
      const { offset } = workflowNotificationQuery.parse(query);
      return deps.workflow.workflowNotificationPage(actor.id, project, offset);
    },
    acknowledgeWorkflowNotification(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      return deps.workflow.acknowledgeWorkflowNotification(actor.id, project, workflowNotificationKey.parse(input));
    },
    conflictFeedbackReport(actor: Principal, project: string, input: unknown) {
      access(actor, project, "policy.configure");
      return deps.workflow.conflictFeedbackReport(actor.id, project, conflictFeedbackReportInput.parse(input));
    },
    sourceChangeAttention(actor: Principal, project: string) {
      access(actor, project, "project.read");
      return deps.changes.attention(project, actor.id);
    },
    resolveSourceChange(actor: Principal, project: string, changeId: string, input: unknown) {
      access(actor, project, "knowledge.confirm");
      const result = deps.changes.resolve(project, actor.id, changeId, sourceChangeDecision.parse(input));
      if (result.status === "not_found")
        throw new LocalApiError("not_found", "Change Ticket is unavailable in this project");
      if (result.status === "conflict")
        throw new LocalApiError("conflict", "Change Ticket review or source revision has changed");
      if (result.status === "forbidden")
        throw new LocalApiError("forbidden", "Change Ticket requires its authorized reviewer");
      return result.change;
    },
    inspectArtifact(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      return deps.artifacts.read(actor.id, project, revisionRef.parse(input)).artifact;
    },
    verifyEvidence(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      const request = inspectEvidenceInput.parse(input);
      return deps.artifacts.verifyEvidence(actor.id, project, request);
    },
    confirmClaim(actor: Principal, project: string, input: unknown) {
      access(actor, project, "knowledge.confirm");
      return deps.assertions.confirmVisibleClaim(project, actor.id, confirmKnowledgeClaim.parse(input));
    },
    confirmDecisionLink(actor: Principal, project: string, input: unknown) {
      access(actor, project, "knowledge.confirm");
      return deps.assertions.confirmVisibleDecisionLink(project, actor.id, confirmDecisionLink.parse(input));
    },
    searchKnowledge(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      return deps.entities
        .search(project, knowledgeSearchQuery.parse(input))
        .map(({ schemaVersion, ref, kind, name }) => ({
          schemaVersion,
          ref,
          kind,
          name,
        }));
    },
    retrieveKnowledge(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      return deps.retrieve(project, knowledgeRetrievalInput.parse(input));
    },
    lookupKnowledge(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      return deps.retrieve.lookup(project, knowledgeLookupInput.parse(input)) ?? null;
    },
    proposeClaim(actor: Principal, project: string, input: unknown) {
      access(actor, project, "proposal.prepare");
      return deps.assertions.proposeVisibleClaim(
        project,
        { id: actor.id, kind: "human" },
        proposeKnowledgeClaim.parse(input),
      );
    },
    proposeLink(actor: Principal, project: string, input: unknown) {
      access(actor, project, "proposal.prepare");
      return deps.assertions.proposeVisibleLink(
        project,
        { id: actor.id, kind: "human" },
        proposeKnowledgeLink.parse(input),
      );
    },
    listKnowledgeProposals(actor: Principal, project: string) {
      access(actor, project, "project.read");
      return deps.assertions.listInferredProposals(project);
    },
    resolveKnowledgeProposal(actor: Principal, project: string, input: unknown) {
      access(actor, project, "knowledge.confirm");
      return deps.assertions.resolveInferredProposal(project, actor.id, resolveKnowledgeProposal.parse(input));
    },
    knowledgeOverview(actor: Principal, project: string) {
      access(actor, project, "project.read");
      return deps.graph.overview(project);
    },
    traverseKnowledge(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      return deps.graph.traverse(project, {
        ...localGraphInput.parse(input),
        scopes: [],
      });
    },
    createWorkItem(actor: Principal, project: string, input: unknown) {
      access(actor, project, "proposal.prepare");
      const request = localWorkItemInput.parse(input);
      if (request.sources.some((ref) => !deps.provenance.isCurrentVisible(project, ref))) {
        throw new LocalApiError("invalid_input", "Source snapshot is unavailable in this project");
      }
      const fields = {
        schemaVersion: 0 as const,
        id: request.id,
        kind: "work_item" as const,
        name: request.title,
        description: request.description,
        sources: request.sources,
      };
      const findIdempotent = () => {
        const entity = deps.entities.get(project, request.id);
        if (!entity) return undefined;
        if (
          entity.kind === fields.kind &&
          entity.name === fields.name &&
          entity.description === fields.description &&
          hashJson(entity.sources ?? []) === hashJson(fields.sources)
        )
          return entity;
        throw new LocalApiError("conflict", "Work Item ID is already used by different content");
      };
      const existing = findIdempotent();
      if (existing) return existing;
      try {
        return deps.entities.create(project, fields);
      } catch (error) {
        const retry = findIdempotent();
        if (retry) return retry;
        throw error;
      }
    },
    stageDraft(actor: Principal, project: string, input: unknown) {
      const pins = access(actor, project, "proposal.prepare");
      const { proposal, id, revision } = localDraftInput.parse(input);
      const item = deps.entities.get(project, proposal.workItem.id);
      if (item?.kind !== "work_item" || !equal(item.ref, proposal.workItem)) {
        throw new LocalApiError("conflict", "Draft requires the current project Work Item revision");
      }
      if (!deps.config.get(pins.configuration)) {
        throw new LocalApiError("conflict", "An active project configuration is required");
      }
      if (proposal.citations.some(({ snapshot }) => !deps.provenance.isCurrentVisible(project, snapshot))) {
        throw new LocalApiError("invalid_input", "Draft source snapshot is unavailable");
      }
      const artifact = agentTicket.parse({
        ...proposal,
        ref: { id, revision, contentHash: "0".repeat(64) },
      });
      artifact.ref.contentHash = agentTicketHash(artifact);
      const current = deps.reviews.transaction((tx) => tx.currentReview(id));
      if (
        current?.projectId === project &&
        equal(current.artifact.ref, artifact.ref) &&
        equal(current.pins.configuration, pins.configuration) &&
        equal(current.pins.policy, pins.policy)
      ) {
        return current.artifact;
      }
      deps.reviews.stageReview({
        projectId: project,
        artifact,
        state: "needs_review",
        pins,
      });
      return artifact;
    },
    approveDraft(actor: Principal, project: string, input: unknown) {
      access(actor, project, "ticket.approve");
      const request = approveAgentTicketInput.parse(input);
      const result = approveAgentTicket(
        deps.reviews,
        {
          resolve: (reviewer, draftProject) =>
            draftProject === project ? deps.authority.approvalAuthority.resolve(reviewer, project) : undefined,
        },
        actor,
        request,
      );
      if (!result.ok) {
        const code = result.error.code === "internal" ? "conflict" : result.error.code;
        throw new LocalApiError(code, result.error.message);
      }
      return result.ticket;
    },
    startRun(actor: Principal, project: string, input: unknown) {
      access(actor, project, "workflow.start");
      return deps.workflow.start(actor.id, {
        ...localRunStart.parse(input),
        projectId: project,
      });
    },
    inspectWorkItem(actor: Principal, project: string, input: unknown) {
      access(actor, project, "project.read");
      const result = deps.workflow.inspectWorkItem(actor.id, project, revisionRef.parse(input));
      if (!result) throw new LocalApiError("not_found", "Work Item was not found");
      return result;
    },
    reviewInbox(actor: Principal, project: string, query: unknown) {
      access(actor, project, "project.read");
      return deps.workflow.reviewInbox(actor.id, project, localReviewQuery.parse(query).offset);
    },
    inspectRunReview(actor: Principal, project: string, runId: string) {
      access(actor, project, "project.read");
      try {
        return deps.workflow.inspectReview(actor.id, project, id.parse(runId));
      } catch (error) {
        if (error instanceof Error && error.message === "Workflow run is unavailable")
          throw new LocalApiError("not_found", "Workflow run was not found");
        throw error;
      }
    },
    inspectRun: inspect,
    inspectPriorDraft(actor: Principal, project: string, runId: string, draftId: string) {
      access(actor, project, "project.read");
      let result;
      try {
        result = deps.workflow.inspectPriorDraft(actor.id, project, runId, draftId);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "Workflow run is unavailable") throw error;
      }
      if (!result) throw new LocalApiError("not_found", "A visible previous revision is unavailable");
      return result;
    },
    inspectRunEvidence(actor: Principal, project: string, runId: string, evidenceId: string) {
      const { run } = inspect(actor, project, runId);
      try {
        return deps.artifacts.inspectRunEvidence(project, run.id, run.ordinal, id.parse(evidenceId));
      } catch {
        throw new LocalApiError("not_found", "Evidence is unavailable for this workflow");
      }
    },
    inspectPolicyAudit(actor: Principal, project: string, runId: string, after?: number) {
      access(actor, project, "policy.configure");
      inspect(actor, project, runId);
      return deps.workflow.policyAudit(actor.id, project, runId, after);
    },
    previewRunPolicy(actor: Principal, project: string, runId: string) {
      access(actor, project, "policy.configure");
      inspect(actor, project, runId);
      const preview = deps.workflow.previewEffect(actor.id, project, runId);
      if (!preview) throw new LocalApiError("not_found", "The current workflow step has no effect policy");
      return preview;
    },
    inspectRunContext(actor: Principal, project: string, runId: string) {
      access(actor, project, "project.read");
      let context;
      try {
        context = deps.workflow.inspectContext(actor.id, project, id.parse(runId));
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "Workflow run is unavailable") throw error;
      }
      if (!context) throw new LocalApiError("not_found", "Workflow context is unavailable");
      return context;
    },
    replayRunContext(actor: Principal, project: string, runId: string, input: unknown) {
      access(actor, project, "project.read");
      const ref = revisionRef.parse(input);
      let replay;
      try {
        replay = deps.workflow.replayContext(actor.id, project, id.parse(runId), ref);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "Workflow run is unavailable") throw error;
      }
      if (!replay) throw new LocalApiError("not_found", "Historical workflow context is unavailable");
      return replay;
    },
    answerRun(actor: Principal, project: string, runId: string, input: unknown) {
      access(actor, project, "ticket.approve");
      const command = localRunAnswer.parse(input);
      if (command.checkpoint.runId !== runId)
        throw new LocalApiError("invalid_input", "Review checkpoint does not match the route");
      inspect(actor, project, runId);
      return deps.workflow.answer(actor.id, command);
    },
    feedbackRunConflict(actor: Principal, project: string, runId: string, input: unknown) {
      access(actor, project, "ticket.approve");
      const command = workflowConflictFeedback.parse(input);
      if (command.checkpoint.runId !== runId)
        throw new LocalApiError("invalid_input", "Review checkpoint does not match the route");
      inspect(actor, project, runId);
      return deps.workflow.feedback(actor.id, command);
    },
    cancelRun(actor: Principal, project: string, runId: string, input: unknown) {
      access(actor, project, "workflow.start");
      const checkpoint = localRunCancel.parse(input);
      if (checkpoint.runId !== runId)
        throw new LocalApiError("invalid_input", "Cancellation checkpoint does not match the route");
      inspect(actor, project, runId);
      return deps.workflow.cancel(actor.id, checkpoint);
    },
  };
}
