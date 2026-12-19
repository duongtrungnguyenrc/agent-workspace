import {
  evaluateDeliveryPaths,
  evaluateManagedEffect,
  evaluateManagedTool,
  policyDecision,
} from "../application/managed-policy.ts";
import { createPolicyDecisions } from "./policy-decisions.ts";
import { approveAgentTicket } from "../application/approve-agent-ticket.ts";
import { createAgentTicketReviewStore } from "./agent-ticket-reviews.ts";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import type { createArtifacts } from "./artifacts.ts";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { hashJson } from "../application/content-hash.ts";
import {
  canRetryStep,
  checkedOutputs,
  initialFlags,
  nextWorkflowStep,
  workflowStep,
  type Flags,
  type Outputs,
  type WorkflowStep,
} from "../application/workflow-runtime.ts";
import { agentTicket, id, revisionRef, workflowKnowledgeTool } from "../contracts/v0.ts";
import {
  runtimeOutputs,
  conflictFeedbackRecord,
  startWorkflowInput,
  workflowAnswer,
  workflowCheckpoint,
  workflowCompletion,
  workflowConflictFeedback,
  workflowRunView,
} from "../contracts/workflow-runtime.ts";
import { createKnowledgeEntityStore } from "./knowledge-entities.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { createMachineCredentials, machinePrincipal } from "./machine-credentials.ts";
import { createProjectConfigStore } from "./project-config.ts";
import { readTransaction, writeTransaction } from "./transaction.ts";
import { createWorkflowReadiness } from "./workflow-readiness.ts";
import { createConflictFeedbackReports } from "./conflict-feedback-report.ts";
import { createWorkflowNotificationStore } from "./workflow-notifications.ts";
import {
  workflowNotificationKey,
  type WorkflowNotification,
  type WorkflowNotificationKey,
} from "../contracts/workflow-notifications.ts";
import { entitySourcesAreVisible } from "./knowledge-visibility.ts";
import type { boardStage } from "../contracts/local-api.ts";
import { knowledgeEntity } from "../contracts/knowledge.ts";
import { type GitWorktree, gitWorktree } from "../contracts/git-worktree.ts";
import { createGitWorktreeStore } from "./git-worktrees.ts";
import { createGitCommitStore } from "./git-commits.ts";
import { gitCommitCandidate, gitCommitApproval, type GitCommitCandidate } from "../contracts/git-commit.ts";
import type { LocalDeliveryRecord } from "../contracts/artifacts.ts";
import { redactSensitiveValue } from "../../server/security/redaction.ts";

type State = z.infer<typeof workflowRunView>["state"];
type Machine = z.infer<typeof machinePrincipal>;

type Run = z.infer<typeof workflowRunView>;

const defaults = { timeoutMs: 300_000 };
const initialState = (step: WorkflowStep): State =>
  step.terminal ?? (step.control?.kind === "human_review" ? "waiting_human" : "queued");

export function createWorkflowRuns(
  db: DatabaseSync,
  time = () => new Date(),
  receipts?: Pick<ReturnType<typeof createArtifacts>, "verificationResult" | "deliveryProof" | "deliveryResult">,
  repositoryHead?: (path: string, prepared?: GitWorktree) => string,
  recordLocalDelivery?: (record: LocalDeliveryRecord) => NonNullable<LocalDeliveryRecord["graph"]>,
) {
  const authority = createLocalProjectAuthority(db);
  const credentials = createMachineCredentials(db);
  const configurations = createProjectConfigStore(db);
  const entities = createKnowledgeEntityStore(db);
  const readiness = createWorkflowReadiness(db);
  const notifications = createWorkflowNotificationStore(db);
  const policyDecisions = createPolicyDecisions(db);
  const recordPolicy = policyDecisions.record;
  const reviews = createAgentTicketReviewStore(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const gitWorktrees = createGitWorktreeStore(db);
  const gitCommits = createGitCommitStore(db);
  const priorApproval = db.prepare(`
    SELECT executable_ref, session_id FROM sdd_workflow_effect_approvals
    WHERE run_id = ? AND ordinal < ? ORDER BY ordinal DESC LIMIT 1
  `);
  const lastEffectDecision = db.prepare(`
    SELECT json_extract(document, '$.outcome') AS outcome,
           json_extract(document, '$.reason') AS reason,
           json_extract(document, '$.changedPathsHash') AS paths_hash
    FROM sdd_policy_decisions
    WHERE project_id = ? AND run_id = ? AND ordinal = ? AND actor_id = ?
      AND json_extract(document, '$.phase') = ?
      AND json_extract(document, '$.resource') = ?
      AND json_extract(document, '$.version') = ?
    ORDER BY sequence DESC LIMIT 1
  `);
  const recentRuns = db.prepare(`
    SELECT id FROM sdd_workflow_runs WHERE project_id = ?
    ORDER BY CASE state WHEN 'waiting_human' THEN 0 WHEN 'held' THEN 1 ELSE 2 END,
      updated_at DESC, id LIMIT 101 OFFSET ?
  `);
  const itemRuns = db.prepare(`
    SELECT id, state FROM sdd_workflow_runs
    WHERE project_id = ?
      AND json_extract(work_item_ref, '$.id') = ?
      AND json_extract(work_item_ref, '$.revision') = ?
      AND json_extract(work_item_ref, '$.contentHash') = ?
    ORDER BY updated_at DESC, id
  `);
  const unstartedItems = db.prepare(`
    SELECT revision.document
    FROM sdd_knowledge_entities entity
    JOIN sdd_knowledge_entity_revisions revision
      ON revision.project_id = entity.project_id AND revision.entity_id = entity.entity_id
    WHERE entity.project_id = ? AND entity.kind = 'work_item'
      AND revision.revision = (
        SELECT max(newer.revision) FROM sdd_knowledge_entity_revisions newer
        WHERE newer.project_id = entity.project_id AND newer.entity_id = entity.entity_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM sdd_workflow_runs run
        WHERE run.project_id = revision.project_id
          AND json_extract(run.work_item_ref, '$.id') = revision.entity_id
          AND json_extract(run.work_item_ref, '$.revision') = revision.revision
          AND json_extract(run.work_item_ref, '$.contentHash') = revision.content_hash
      )
      AND ${entitySourcesAreVisible("revision", "'[]'")}
    ORDER BY revision.created_at DESC, revision.entity_id LIMIT 101 OFFSET ?
  `);
  const runQuery = db.prepare(`
    SELECT r.*, s.step_id, s.attempt, s.available_at, s.lease_id, s.lease_actor, s.lease_credential, s.lease_until
    FROM sdd_workflow_runs r
    JOIN sdd_workflow_steps s ON s.run_id = r.id AND s.ordinal = r.current_step
    WHERE r.id = ?
  `);
  const startedByRequest = db.prepare(`
    SELECT id, request_hash FROM sdd_workflow_runs WHERE project_id = ? AND actor_id = ? AND request_id = ?
  `);
  const insertRun = db.prepare(`
    INSERT INTO sdd_workflow_runs
      (id, project_id, actor_id, request_id, request_hash, config_revision, config_hash,
       policy_ref, workflow_ref, work_item_ref, state, current_step, version, flags, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?)
  `);
  const enqueue = db.prepare(`
    INSERT INTO sdd_workflow_steps (run_id, ordinal, step_id, state, available_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const stepTo = db.prepare(`
    UPDATE sdd_workflow_steps SET state = ?, outputs = ?, available_at = ?,
      lease_id = NULL, lease_actor = NULL, lease_credential = NULL, lease_until = NULL
    WHERE run_id = ? AND ordinal = ?
  `);
  const advance = db.prepare(`
    UPDATE sdd_workflow_runs SET state = ?, current_step = ?, version = version + 1, flags = ?, updated_at = ?
    WHERE id = ? AND version = ?
  `);
  const append = db.prepare(`
    INSERT INTO sdd_workflow_events (run_id, ordinal, version, type, actor_id, payload, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const queued = db.prepare(`
    SELECT r.id FROM sdd_workflow_runs r JOIN sdd_workflow_steps s
      ON s.run_id = r.id AND s.ordinal = r.current_step
    WHERE r.project_id = ? AND r.state = 'queued' AND s.available_at <= ?
      AND (? IS NULL OR r.id = ?)
    ORDER BY s.available_at, r.created_at, r.id LIMIT 1
  `);
  const claimLease = db.prepare(`
    UPDATE sdd_workflow_steps SET state = 'running', attempt = attempt + 1, lease_id = ?,
      lease_actor = ?, lease_credential = ?, lease_until = ?
    WHERE run_id = ? AND ordinal = ?
  `);
  const expired = db.prepare(`
    SELECT r.id FROM sdd_workflow_runs r JOIN sdd_workflow_steps s
      ON s.run_id = r.id AND s.ordinal = r.current_step
    WHERE r.project_id = ? AND r.state = 'running' AND s.lease_until <= ?
    ORDER BY s.lease_until, r.id LIMIT 100
  `);
  const resultOfStep = db.prepare(`
    SELECT outputs FROM sdd_workflow_steps WHERE run_id = ? AND step_id = ?
      AND ordinal < ? AND state = 'succeeded' ORDER BY ordinal DESC LIMIT 1
  `);
  const commandResult = db.prepare(`
    SELECT request_hash, response FROM sdd_workflow_commands
    WHERE run_id = ? AND actor_id = ? AND request_id = ?
  `);
  const rememberCommand = db.prepare(`
    INSERT INTO sdd_workflow_commands (run_id, actor_id, request_id, request_hash, response)
    VALUES (?, ?, ?, ?, ?)
  `);
  const lastVerification = db.prepare(`
    SELECT json_extract(payload, '$.verificationEvidence') AS evidence_id
    FROM sdd_workflow_events WHERE run_id = ? AND type = 'step.completed'
      AND json_type(payload, '$.verificationEvidence') = 'text'
    ORDER BY sequence DESC LIMIT 1
  `);
  const events = db.prepare(`
    SELECT sequence, ordinal, version, type, actor_id, payload, occurred_at
    FROM sdd_workflow_events WHERE run_id = ? AND sequence > ? ORDER BY sequence LIMIT 100
  `);

  function decode(runId: string) {
    const row = runQuery.get(runId);
    if (!row) throw new Error("Workflow run is unavailable");
    const projectId = String(row.project_id);
    const snapshot = workflowRunView.parse({
      id: row.id,
      projectId,
      actorId: row.actor_id,
      workflow: JSON.parse(String(row.workflow_ref)),
      policy: JSON.parse(String(row.policy_ref)),
      workItem: JSON.parse(String(row.work_item_ref)),
      configuration: {
        id: projectId,
        revision: row.config_revision,
        contentHash: row.config_hash,
      },
      state: row.state,
      step: row.step_id,
      ordinal: row.current_step,
      version: row.version,
      attempt: row.attempt,
    });
    return { row, snapshot, flags: JSON.parse(String(row.flags)) as Flags };
  }

  function definition(run: Run) {
    const pinned = configurations
      .get(run.configuration)
      ?.workflows.find(
        ({ ref }) =>
          ref.id === run.workflow.id &&
          ref.revision === run.workflow.revision &&
          ref.contentHash === run.workflow.contentHash,
      );
    if (!pinned) throw new Error("Pinned workflow definition is unavailable");
    return pinned.definition;
  }

  function controller(
    actorId: string,
    projectId: string,
    action: "workflow.start" | "ticket.approve" | "delivery.approve" | "project.read" | "invariant.waive",
  ) {
    const permission = authority.authorize(id.parse(actorId), projectId, action);
    if (!permission) throw new Error("Actor is not authorized for this workflow operation");
    return permission;
  }

  function worker(input: Machine, projectId: string) {
    const actor = machinePrincipal.parse(input);
    if (actor.kind !== "runner" || !credentials.canAct(actor, projectId, "workflow.execute")) {
      throw new Error("A project-scoped runner credential is required");
    }
    return actor;
  }

  function requireLease(snapshot: Run, row: Record<string, unknown>, actor: Machine, leaseId: string, now: string) {
    if (
      snapshot.state !== "running" ||
      row.lease_id !== leaseId ||
      row.lease_actor !== actor.id ||
      row.lease_credential !== actor.credentialId ||
      typeof row.lease_until !== "string" ||
      row.lease_until <= now
    ) {
      throw new Error("Current workflow lease is unavailable or expired");
    }
  }

  function effectEvaluation(
    run: Run,
    step: WorkflowStep,
    requested: string,
    contextReady: boolean,
    checkLiveHead = true,
  ) {
    const control = step.control;
    if (control?.kind !== "effect")
      return {
        decision: policyDecision("deny", "step_capability_mismatch"),
        authorization: undefined,
        deliveryPaths: undefined,
        requiresRepositoryCheck: false,
      };
    const manifest = configurations.get(run.configuration)?.manifest;
    const capability = manifest?.policy.capabilities.find(({ id }) => id === control.capability);
    const approval =
      contextReady && requested === control.capability ? readiness.effect(run, control.requiresApproval) : undefined;
    const evidenceId =
      capability?.kind === "deliver" && approval ? lastVerification.get(run.id)?.evidence_id : undefined;
    const proof =
      typeof evidenceId === "string" && approval
        ? receipts?.deliveryProof(run.projectId, run.id, evidenceId, approval.bundle)
        : undefined;
    const binding =
      proof && approval && (!proof.executable || hashJson(proof.executable) === hashJson(approval.executable))
        ? proof
        : undefined;
    let decision = evaluateManagedEffect({
      requested,
      declared: control.capability,
      action: step.action,
      capability,
      ready: !!approval,
      verifiedRepository: binding?.repository,
    });
    if (decision.outcome === "allow" && capability?.kind === "deliver" && binding) {
      const candidate = gitCommits.get(run.projectId, run.id, binding.repository);
      if (
        candidate &&
        (candidate.commit !== binding.commit ||
          candidate.diffHash !== binding.diffHash ||
          !matchesCommitApproval(candidate, evidenceId))
      )
        decision = policyDecision("deny", "commit_approval_required");
    }
    const gitBaselines = capability?.kind === "execute" ? approval?.gitBaselines : new Map<string, string>();
    const prepared = capability?.kind === "execute" ? gitWorktrees.list(run.projectId, run.id) : [];
    if (decision.outcome === "allow" && checkLiveHead) {
      if (
        !gitBaselines ||
        prepared.some(
          (plan) =>
            gitBaselines.get(plan.repository) !== plan.baseCommit ||
            hashJson(plan.context) !== hashJson(approval?.bundle ?? null) ||
            hashJson(plan.executable) !== hashJson(approval?.executable ?? null),
        )
      )
        decision = policyDecision("deny", "repository_head_unavailable");
      for (const [repository, expected] of gitBaselines ?? []) {
        if (decision.outcome === "deny") break;
        const path = manifest?.repositories.find(({ id }) => id === repository)?.path;
        try {
          const head =
            path &&
            repositoryHead?.(
              path,
              prepared.find((plan) => plan.repository === repository),
            );
          if (head === expected) continue;
          decision = policyDecision("deny", head ? "repository_head_changed" : "repository_head_unavailable");
        } catch {
          decision = policyDecision("deny", "repository_head_unavailable");
        }
        break;
      }
    }
    return {
      decision,
      requiresRepositoryCheck:
        capability?.kind === "execute" && (!gitBaselines || gitBaselines.size > 0 || prepared.length > 0),
      ...(decision.outcome === "allow" &&
        approval && {
          authorization: {
            sessionId: approval.sessionId,
            bundle: approval.bundle,
            executable: approval.executable,
            ...(binding &&
              typeof evidenceId === "string" && {
                verificationEvidence: evidenceId,
                verificationBinding: binding,
              }),
          },
          deliveryPaths: capability?.deliveryPaths,
        }),
    };
  }

  function event(run: Run, type: string, actorId: string | null, payload: object, now: string) {
    append.run(run.id, run.ordinal, run.version, type, actorId, JSON.stringify(payload), now);
  }

  function transition(
    before: Run,
    state: State,
    ordinal: number,
    flags: Flags,
    type: string,
    actorId: string | null,
    payload: object,
    now: string,
  ) {
    const write = advance.run(state, ordinal, JSON.stringify(flags), now, before.id, before.version);
    if (write.changes !== 1) throw new Error("Workflow checkpoint has changed");
    const { snapshot } = decode(before.id);
    event(snapshot, type, actorId, payload, now);
    return snapshot;
  }

  function finish(
    run: Run,
    current: WorkflowStep,
    outputs: Outputs,
    flags: Flags,
    actorId: string,
    type: string,
    now: string,
    payload: object = {},
  ) {
    const next = nextWorkflowStep(current, flags);
    stepTo.run("succeeded", JSON.stringify(outputs), now, run.id, run.ordinal);
    if (next.terminal) return transition(run, "succeeded", run.ordinal, flags, type, actorId, payload, now);
    if (!next.step) {
      return transition(
        run,
        "held",
        run.ordinal,
        flags,
        type,
        actorId,
        { ...payload, reason: "no_matching_transition" },
        now,
      );
    }
    const nextStep = workflowStep(definition(run), next.step);
    const state = initialState(nextStep);
    enqueue.run(run.id, run.ordinal + 1, next.step, state, now);
    return transition(
      run,
      state,
      run.ordinal + 1,
      flags,
      type,
      actorId,
      { ...payload, completedStep: run.ordinal },
      now,
    );
  }

  function fail(run: Run, current: WorkflowStep, flags: Flags, actorId: string | null, reason: string, now: string) {
    const retry =
      reason !== "repository_head_changed" &&
      reason !== "repository_head_unavailable" &&
      reason !== "repository_head_check_missing" &&
      canRetryStep(current, run.attempt);
    const state: State = retry ? "queued" : current.control?.kind === "effect" ? "held" : "failed";
    const available = retry ? new Date(Date.parse(now) + (current.retry?.delayMs ?? 0)).toISOString() : now;
    stepTo.run(state, null, available, run.id, run.ordinal);
    return transition(run, state, run.ordinal, flags, "step.failed", actorId, { reason, retry }, now);
  }

  function once(run: Run, actorId: string, requestId: string, hash: string, action: () => Run) {
    const previous = commandResult.get(run.id, actorId, requestId);
    if (previous) {
      if (previous.request_hash !== hash) throw new Error("Workflow request key was reused with different input");
      return workflowRunView.parse(JSON.parse(String(previous.response)));
    }
    const result = action();
    rememberCommand.run(run.id, actorId, requestId, hash, JSON.stringify(result));
    return result;
  }

  function reviewPermissions(run: Run, gate: WorkflowStep) {
    const capabilities = new Set(
      definition(run).steps.flatMap((step) =>
        step.control?.kind === "effect" && step.control.requiresApproval === gate.id ? [step.control.capability] : [],
      ),
    );
    return {
      gatesEffect: capabilities.size > 0,
      delivery:
        configurations
          .get(run.configuration)
          ?.manifest.policy.capabilities.some((item) => item.kind === "deliver" && capabilities.has(item.id)) ?? false,
    };
  }

  function workflowNotifications(actorId: string, projectId: string, runId?: string) {
    controller(actorId, projectId, "project.read");
    const canApprove = !!authority.authorize(actorId, projectId, "ticket.approve");
    const canManage = !!authority.authorize(actorId, projectId, "policy.configure");
    const entries: WorkflowNotification[] = [];
    for (const event of notifications.eligible(projectId, actorId, canApprove, canManage, runId)) {
      const { snapshot: run, row } = decode(event.runId);
      let kind: WorkflowNotification["kind"];
      let deadline: string | undefined;
      let occurredAt = event.occurredAt;
      if (run.state === "waiting_human") {
        const gate = workflowStep(definition(run), run.step);
        if (gate.control?.kind !== "human_review") continue;
        const assignment = reviewAssignment(gate, String(row.available_at));
        const canReview =
          canApprove &&
          (!assignment?.assignee || assignment.assignee === actorId) &&
          (!reviewPermissions(run, gate).delivery || !!authority.authorize(actorId, projectId, "delivery.approve"));
        deadline = assignment?.deadline;
        if (assignment?.expired && deadline) {
          if (!canReview && !canManage && run.actorId !== actorId) continue;
          kind = "approval_expired";
          occurredAt = deadline;
        } else {
          if (!canReview) continue;
          kind = "approval";
        }
      } else if (run.state === "held" || run.state === "failed") {
        kind = run.state;
      } else continue;
      const key = { runId: run.id, eventSequence: event.eventSequence, kind };
      const acknowledgedAt = notifications.acknowledgedAt(actorId, key);
      const item = entities.getRevision(projectId, run.workItem);
      entries.push({
        ...key,
        workItem: run.workItem,
        title: item && itemSourcesArePublic(projectId, item) ? item.name : run.workItem.id,
        step: run.step,
        ordinal: run.ordinal,
        occurredAt,
        deadline,
        delivery: acknowledgedAt ? "acknowledged" : "unread",
        acknowledgedAt,
      });
    }
    return entries.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.eventSequence - a.eventSequence);
  }

  function workflowStage(run: Run, step: WorkflowStep): z.output<typeof boardStage> {
    switch (run.state) {
      case "succeeded":
        return "done";
      case "held":
        return "blocked";
      case "failed":
        return "failed";
      case "cancelled":
        return "cancelled";
    }
    if (
      step.action === "verify-workspace" ||
      (step.control?.kind === "human_review" && reviewPermissions(run, step).delivery)
    )
      return "review_delivery";
    if (step.control?.kind === "effect") {
      const { capability: capabilityId } = step.control;
      const capability = configurations
        .get(run.configuration)
        ?.manifest.policy.capabilities.find(({ id }) => id === capabilityId);
      if (capability?.kind === "deliver") return "review_delivery";
      return run.state === "queued" ? "ready" : "executing";
    }
    if (run.state === "waiting_human") return "needs_approval";
    if (run.state === "queued" && run.ordinal === 1 && run.attempt === 0 && step.action === "parse-intent")
      return "inbox";
    return "analyzing";
  }

  function reviewAssignment(gate: WorkflowStep, startedAt: string) {
    if (gate.control?.kind !== "human_review") return undefined;
    const { assignee, deadlineMs } = gate.control;
    if (!assignee && !deadlineMs) return undefined;
    const deadline = deadlineMs ? new Date(Date.parse(startedAt) + deadlineMs).toISOString() : undefined;
    return {
      assignee,
      deadline,
      expired: deadline !== undefined && time().toISOString() >= deadline,
    };
  }

  function previousExecutable(run: Run) {
    const row = priorApproval.get(run.id, run.ordinal);
    return row && revisionRef.parse(JSON.parse(String(row.executable_ref)));
  }

  function commitApprovalPending(run: Run) {
    const evidenceId = lastVerification.get(run.id)?.evidence_id;
    return gitWorktrees.list(run.projectId, run.id).some(({ repository }) => {
      const candidate = gitCommits.get(run.projectId, run.id, repository);
      return !!candidate && !matchesCommitApproval(candidate, evidenceId);
    });
  }

  function matchesCommitApproval(candidate: GitCommitCandidate, evidenceId: unknown) {
    const { projectId, runId, repository } = candidate.worktree;
    const approval = gitCommits.approval(projectId, runId, repository);
    return (
      !!approval && approval.verificationEvidence === evidenceId && hashJson(approval.candidate) === hashJson(candidate)
    );
  }

  function verificationApproval(run: Run) {
    const approval = priorApproval.get(run.id, run.ordinal);
    const executable = approval && revisionRef.parse(JSON.parse(String(approval.executable_ref)));
    const context = approval && executable && readiness.verification(run, String(approval.session_id), executable);
    if (!context || !executable)
      throw new Error("Verification requires the current Context Session and approved ExecutableTicket");
    return { context, executable };
  }

  function itemSourcesArePublic(projectId: string, item: NonNullable<ReturnType<typeof entities.getRevision>>) {
    return (item.sources ?? []).every((ref) => provenance.isPublicHistory(projectId, ref));
  }

  function visibleDraft(run: Run, draft: z.output<typeof agentTicket>) {
    const item = entities.getRevision(run.projectId, run.workItem);
    return (
      hashJson(draft.workItem) === hashJson(run.workItem) &&
      !!item &&
      itemSourcesArePublic(run.projectId, item) &&
      draft.citations.every(({ snapshot }) => provenance.isCurrentVisible(run.projectId, snapshot))
    );
  }

  function machineRun(input: Machine, projectId: string, runId: string, leaseId?: string) {
    const actor = machinePrincipal.parse(input);
    if (!credentials.canAct(actor, projectId, "project.read")) {
      throw new Error("Workflow query is unauthorized");
    }
    const { snapshot, row } = decode(id.parse(runId));
    if (snapshot.projectId !== projectId) throw new Error("Workflow run is unavailable");
    const step = workflowStep(definition(snapshot), snapshot.step);
    const hasLease =
      !!leaseId &&
      actor.kind === "runner" &&
      credentials.canAct(actor, projectId, "workflow.execute") &&
      snapshot.state === "running" &&
      row.lease_id === leaseId &&
      row.lease_actor === actor.id &&
      row.lease_credential === actor.credentialId &&
      String(row.lease_until) > time().toISOString();
    const canSubmit =
      hasLease && step.control?.kind !== "effect" && !["discover-context", "verify-workspace"].includes(step.action);
    return {
      ...snapshot,
      canSubmit,
      knowledgeTools: hasLease ? (step.knowledgeTools ?? []) : [],
    };
  }

  return {
    start(actorId: string, input: z.input<typeof startWorkflowInput>) {
      const request = startWorkflowInput.parse(input);
      return writeTransaction(db, () => {
        const permission = controller(actorId, request.projectId, "workflow.start");
        const hash = hashJson(request);
        const existing = startedByRequest.get(request.projectId, actorId, request.requestId);
        if (existing) {
          if (existing.request_hash !== hash) throw new Error("Workflow request key was reused with different input");
          return decode(String(existing.id)).snapshot;
        }
        const active = configurations.get(permission.configuration);
        const pinned =
          active?.ref.id === request.projectId && active.workflows.find(({ ref }) => ref.id === request.workflowId);
        const workItem = entities.getRevision(request.projectId, request.workItem);
        if (!pinned || workItem?.kind !== "work_item") {
          throw new Error("An active workflow and exact Work Item revision are required");
        }
        const runId = randomUUID();
        const now = time().toISOString();
        const state = initialState(workflowStep(pinned.definition, pinned.definition.start));
        insertRun.run(
          runId,
          request.projectId,
          actorId,
          request.requestId,
          hash,
          active.ref.revision,
          active.ref.contentHash,
          JSON.stringify(permission.policy),
          JSON.stringify(pinned.ref),
          JSON.stringify(request.workItem),
          state,
          JSON.stringify(initialFlags),
          now,
          now,
        );
        enqueue.run(runId, 1, pinned.definition.start, state, now);
        const { snapshot } = decode(runId);
        event(snapshot, "run.started", actorId, {}, now);
        return snapshot;
      });
    },
    inspect(actorId: string, runId: string, afterSequence = 0, projectId?: string) {
      return readTransaction(db, () => {
        const { snapshot } = decode(id.parse(runId));
        if (projectId !== undefined && snapshot.projectId !== projectId) {
          throw new Error("Workflow run is unavailable");
        }
        controller(actorId, snapshot.projectId, "project.read");
        return {
          run: snapshot,
          events: events.all(runId, z.int().nonnegative().parse(afterSequence)).map((entry) => ({
            sequence: Number(entry.sequence),
            ordinal: Number(entry.ordinal),
            version: Number(entry.version),
            type: String(entry.type),
            actorId: entry.actor_id === null ? null : String(entry.actor_id),
            occurredAt: String(entry.occurred_at),
            payload: JSON.parse(String(entry.payload)),
          })),
        };
      });
    },
    inspectWorkItem(actorId: string, projectId: string, ref: Run["workItem"]) {
      return readTransaction(db, () => {
        controller(actorId, projectId, "project.read");
        const item = entities.getRevision(projectId, ref);
        if (item?.kind !== "work_item" || !itemSourcesArePublic(projectId, item)) return null;
        return { item, runs: itemRuns.all(projectId, ref.id, ref.revision, ref.contentHash) };
      });
    },
    reviewInbox(actorId: string, projectId: string, offset = 0) {
      return readTransaction(db, () => {
        controller(actorId, projectId, "project.read");
        const rows = recentRuns.all(projectId, offset);
        const incoming = unstartedItems.all(projectId, offset);
        return {
          hasMore: (rows.length > 100 || incoming.length > 100) && offset < 10_000,
          unstarted: incoming.slice(0, 100).map(({ document }) => {
            const item = knowledgeEntity.parse(JSON.parse(String(document)));
            return {
              ref: item.ref,
              title: item.name,
              description: item.description,
              sourceCount: item.sources?.length ?? 0,
            };
          }),
          runs: rows.slice(0, 100).map(({ id }) => {
            const { snapshot: run, row } = decode(String(id));
            const gate = workflowStep(definition(run), run.step);
            const item = entities.getRevision(projectId, run.workItem);
            return {
              run,
              stage: workflowStage(run, gate),
              assignment: run.state === "waiting_human" ? reviewAssignment(gate, String(row.available_at)) : undefined,
              title: item && itemSourcesArePublic(projectId, item) ? item.name : run.workItem.id,
            };
          }),
        };
      });
    },
    inspectReview(actorId: string, projectId: string, runId: string) {
      return readTransaction(db, () => {
        const { snapshot, row } = decode(runId);
        if (snapshot.projectId !== projectId) throw new Error("Workflow run is unavailable");
        controller(actorId, projectId, "project.read");
        const item = entities.getRevision(projectId, snapshot.workItem);
        if (!item) throw new Error("Workflow run is unavailable");
        const gate = workflowStep(definition(snapshot), snapshot.step);
        const { gatesEffect, delivery } = reviewPermissions(snapshot, gate);
        const assignment = reviewAssignment(gate, String(row.available_at));
        const canAnswer =
          snapshot.state === "waiting_human" &&
          !assignment?.expired &&
          (!assignment?.assignee || assignment.assignee === actorId) &&
          gate.control?.kind === "human_review" &&
          !!authority.authorize(actorId, projectId, "ticket.approve") &&
          (!delivery || !!authority.authorize(actorId, projectId, "delivery.approve"));
        const itemVisible = itemSourcesArePublic(projectId, item);
        const context = readiness.inspectContext(snapshot);
        return {
          run: snapshot,
          item: itemVisible
            ? {
                ...item,
                sources: item.sources?.filter((ref) => provenance.isCurrentVisible(projectId, ref)),
              }
            : {
                schemaVersion: item.schemaVersion,
                ref: item.ref,
                kind: item.kind,
                name: "Restricted Work Item",
                description: undefined,
                sources: undefined,
              },
          action: gate.action,
          requiredRole: delivery ? "delivery_approver" : "approver",
          canAnswer,
          assignment,
          requiresTicket: gatesEffect,
          executable: delivery ? previousExecutable(snapshot) : undefined,
          context: context ?? null,
          contextReady: !!context && readiness.isReady(snapshot),
          conflictCandidates: itemVisible && context ? readiness.advisoryReview(snapshot) : undefined,
          ...(delivery && commitApprovalPending(snapshot) && { commitApprovalPending: true }),
          drafts: reviews
            .forItem(projectId, snapshot.workItem)
            .map((row) => row.artifact)
            .filter((draft) => visibleDraft(snapshot, draft)),
        };
      });
    },
    inspectPriorDraft(actorId: string, projectId: string, runId: string, draftId: string) {
      return readTransaction(db, () => {
        const { snapshot } = decode(runId);
        if (snapshot.projectId !== projectId) throw new Error("Workflow run is unavailable");
        controller(actorId, projectId, "project.read");
        const current = reviews.inSnapshot.transaction((tx) => tx.currentReview(draftId));
        if (!current || current.projectId !== projectId || !visibleDraft(snapshot, current.artifact)) return undefined;
        const prior = reviews.previous(projectId, current.artifact.ref)?.artifact;
        return prior?.workItem.id === snapshot.workItem.id &&
          prior.citations.every(({ snapshot }) => provenance.isCurrentVisible(projectId, snapshot))
          ? { current: current.artifact.ref, prior }
          : undefined;
      });
    },
    inspectContext(actorId: string, projectId: string, runId: string) {
      return readTransaction(db, () => {
        const { snapshot } = decode(id.parse(runId));
        if (snapshot.projectId !== projectId) throw new Error("Workflow run is unavailable");
        controller(actorId, projectId, "project.read");
        return readiness.inspectContext(snapshot);
      });
    },
    replayContext(actorId: string, projectId: string, runId: string, ref: z.output<typeof revisionRef>) {
      return readTransaction(db, () => {
        const { snapshot } = decode(id.parse(runId));
        if (snapshot.projectId !== projectId) throw new Error("Workflow run is unavailable");
        controller(actorId, projectId, "project.read");
        const configuration = configurations.get(snapshot.configuration);
        if (
          !configuration?.workflows.some((entry) => hashJson(entry.ref) === hashJson(snapshot.workflow)) ||
          hashJson(snapshot.policy) !==
            hashJson({
              id: configuration.manifest.policy.id,
              revision: configuration.ref.revision,
              contentHash: hashJson(configuration.manifest.policy),
            })
        )
          return undefined;
        const archived = readiness.historicalContext(snapshot, ref);
        return (
          archived && {
            runId: snapshot.id,
            workflow: snapshot.workflow,
            policy: snapshot.policy,
            ...archived,
            uncapturedInputs: [
              ...(archived.reanalysis.status === "unavailable" ? ["A usable archive of the discovery graph"] : []),
              "Raw external source content and unobserved upstream revisions",
              "Live provider responses, network state, and the execution environment",
            ],
          }
        );
      });
    },
    inspectMachine(input: Machine, projectId: string, runId: string, leaseId?: string) {
      return readTransaction(db, () => machineRun(input, projectId, runId, leaseId));
    },
    readKnowledge<T>(
      input: Machine,
      scope: { projectId: string; runId: string; leaseId?: string },
      checkpoint: { ordinal: number; version: number },
      tool: z.output<typeof workflowKnowledgeTool>,
      query: (scope: {
        project: string;
        runId: string;
        ordinal: number;
        context: ReturnType<typeof readiness.inspectContext>;
        limits: {
          maxDepth: number;
          maxResults: number;
          includeInferred: boolean;
        };
      }) => T,
    ) {
      const evaluated = writeTransaction(db, () => {
        const {
          canSubmit: _submit,
          knowledgeTools,
          ...run
        } = machineRun(input, scope.projectId, scope.runId, scope.leaseId);
        const decision = evaluateManagedTool(
          knowledgeTools.includes(tool),
          run.ordinal === checkpoint.ordinal && run.version === checkpoint.version,
        );
        recordPolicy(run, input.id, { phase: "mcp", resource: tool }, decision, time().toISOString());
        if (decision.outcome === "deny") return { allowed: false as const };
        const config = configurations.get(run.configuration);
        if (!config) throw new Error("Pinned workflow configuration is unavailable");
        return {
          allowed: true as const,
          data: query({
            project: run.projectId,
            runId: run.id,
            ordinal: run.ordinal,
            context: tool === "space_brief" || tool === "space_rules_for" ? readiness.inspectContext(run) : undefined,
            limits: config.manifest.retrieval,
          }),
        };
      });
      if (!evaluated.allowed) throw new Error("Knowledge tool is unauthorized at this checkpoint");
      return evaluated.data;
    },
    claim(input: Machine, projectId: string, only?: { runId: string; action: string }) {
      const project = id.parse(projectId);
      return writeTransaction(db, () => {
        const actor = worker(input, project);
        const now = time().toISOString();
        for (const { id } of expired.all(project, now)) {
          const { snapshot, flags } = decode(String(id));
          fail(snapshot, workflowStep(definition(snapshot), snapshot.step), flags, null, "lease_expired", now);
        }
        const runId = only ? id.parse(only.runId) : null;
        const ready = queued.get(project, now, runId, runId);
        if (!ready) return undefined;
        const { snapshot, flags } = decode(String(ready.id));
        const step = workflowStep(definition(snapshot), snapshot.step);
        if (only && step.action !== only.action) return undefined;
        const control = step.control?.kind === "effect" ? step.control : undefined;
        const evaluated = control && effectEvaluation(snapshot, step, control.capability, flags.contextReady);
        const authorization = evaluated?.authorization;
        if (control && evaluated) {
          recordPolicy(
            snapshot,
            actor.id,
            { phase: "queue", resource: control.capability },
            evaluated.decision,
            now,
            authorization,
          );
        }
        if (control && !authorization) {
          const policyReason = evaluated?.decision.reason;
          stepTo.run("held", null, now, snapshot.id, snapshot.ordinal);
          transition(
            snapshot,
            "held",
            snapshot.ordinal,
            flags,
            "effect.held",
            actor.id,
            {
              reason:
                policyReason === "repository_head_changed" || policyReason === "repository_head_unavailable"
                  ? policyReason
                  : "context_approval_or_evidence_unavailable",
              policyReason,
            },
            now,
          );
          return undefined;
        }
        const leaseId = randomUUID();
        const leaseUntil = new Date(Date.parse(now) + (step.timeoutMs ?? defaults.timeoutMs)).toISOString();
        const inputs: Outputs = {};
        for (const { step: producer, output } of step.consumes ?? []) {
          const prior = resultOfStep.get(snapshot.id, producer, snapshot.ordinal);
          const values = prior && runtimeOutputs.parse(JSON.parse(String(prior.outputs)));
          if (!values || !Object.hasOwn(values, output)) {
            stepTo.run("held", null, now, snapshot.id, snapshot.ordinal);
            transition(
              snapshot,
              "held",
              snapshot.ordinal,
              flags,
              "step.held",
              actor.id,
              { reason: "pinned_input_unavailable" },
              now,
            );
            return undefined;
          }
          inputs[`${producer}.${output}`] = values[output];
        }
        claimLease.run(leaseId, actor.id, actor.credentialId, leaseUntil, snapshot.id, snapshot.ordinal);
        const run = transition(snapshot, "running", snapshot.ordinal, flags, "step.leased", actor.id, { leaseId }, now);
        return {
          run,
          leaseId,
          leaseUntil,
          action: step.action,
          inputs: step.inputs ?? {},
          consumed: inputs,
          ...(control &&
            authorization && {
              effect: {
                ...authorization,
                capability: control.capability,
                idempotencyKey: `${run.id}:${run.ordinal}:${control.idempotencyKey}`,
              },
            }),
        };
      });
    },
    verificationContext(input: Machine, runId: string, leaseId: string) {
      return readTransaction(db, () => {
        const { snapshot, row } = decode(id.parse(runId));
        const actor = worker(input, snapshot.projectId);
        requireLease(snapshot, row, actor, id.parse(leaseId), time().toISOString());
        if (
          !credentials.canAct(actor, snapshot.projectId, "evidence.verify") ||
          workflowStep(definition(snapshot), snapshot.step).action !== "verify-workspace"
        )
          throw new Error("An active verifier lease is required");
        return verificationApproval(snapshot);
      });
    },
    // The local waiver adapter holds a transaction around this read and its grant.
    waiverTarget(actorId: string, project: string, runId: string) {
      const { snapshot } = decode(id.parse(runId));
      if (snapshot.projectId !== project) throw new Error("Workflow run is unavailable");
      controller(actorId, project, "invariant.waive");
      if (
        !["queued", "running"].includes(snapshot.state) ||
        workflowStep(definition(snapshot), snapshot.step).action !== "verify-workspace"
      )
        throw new Error("The run must be at its verification checkpoint");
      return { run: snapshot, ...verificationApproval(snapshot) };
    },
    conflictFeedbackReport: createConflictFeedbackReports(db),
    workflowNotificationPage(actorId: string, projectId: string, offset = 0) {
      return readTransaction(db, () => {
        const start = z.int().nonnegative().parse(offset);
        const entries = workflowNotifications(actorId, projectId);
        return {
          unread: entries.filter(({ delivery }) => delivery === "unread").length,
          hasMore: entries.length > start + 100,
          notifications: entries.slice(start, start + 100),
        };
      });
    },
    acknowledgeWorkflowNotification(actorId: string, projectId: string, input: WorkflowNotificationKey) {
      const key = workflowNotificationKey.parse(input);
      return writeTransaction(db, () => {
        const notification = workflowNotifications(actorId, projectId, key.runId).find(
          (item) => item.eventSequence === key.eventSequence && item.kind === key.kind,
        );
        if (!notification) throw new Error("Workflow notification is unavailable");
        const acknowledgedAt = notifications.acknowledge(actorId, key, time().toISOString());
        return { ...notification, delivery: "acknowledged" as const, acknowledgedAt };
      });
    },
    policyAudit(actorId: string, projectId: string, runId: string, after = 0) {
      return readTransaction(db, () => {
        const { snapshot } = decode(id.parse(runId));
        if (snapshot.projectId !== projectId) throw new Error("Workflow run is unavailable");
        if (!authority.authorize(actorId, projectId, "policy.configure"))
          throw new Error("Actor is not authorized for this workflow operation");
        return policyDecisions.list(projectId, runId, after);
      });
    },
    prepareWorktree(
      actorId: string,
      project: string,
      runId: string,
      repository: string,
      workspaceHash: string,
      prepare: (path: string, plan: GitWorktree, recorded: boolean) => { path: string },
    ) {
      return writeTransaction(db, () => {
        if (!authority.authorize(actorId, project, "proposal.prepare"))
          throw new Error("Git worktree preparation requires a current project developer session");
        const { snapshot, flags } = decode(id.parse(runId));
        if (snapshot.projectId !== project) throw new Error("Workflow run is unavailable");
        const config = configurations.get(snapshot.configuration);
        const repo = config?.manifest.repositories.find(({ id }) => id === repository);
        if (!repo) throw new Error("Repository is unavailable in the pinned workflow configuration");
        const stored = gitWorktrees.get(project, runId, repository);
        if (stored) return { ...stored, path: prepare(repo.path, stored, true).path };
        const step = workflowStep(definition(snapshot), snapshot.step);
        const control = step.control;
        const capability =
          control?.kind === "effect" &&
          config?.manifest.policy.capabilities.find(({ id }) => id === control.capability);
        if (snapshot.state !== "queued" || control?.kind !== "effect" || !capability || capability.kind !== "execute")
          throw new Error("This run is not queued for an approved execution");
        const approval = flags.contextReady && readiness.effect(snapshot, control.requiresApproval);
        const baseCommit = approval && approval.gitBaselines?.get(repository);
        if (
          !approval ||
          !baseCommit ||
          evaluateManagedEffect({
            requested: control.capability,
            declared: control.capability,
            action: step.action,
            capability,
            ready: true,
          }).outcome !== "allow"
        )
          throw new Error("Approved context must pin a verified Git observation for this repository");
        const plan = gitWorktree.parse({
          projectId: project,
          runId,
          repository,
          configuration: snapshot.configuration,
          context: approval.bundle,
          executable: approval.executable,
          workspaceHash,
          baseCommit,
          branch: `sdd/${hashJson({ project, repository, executable: approval.executable })}`,
        });
        if (gitWorktrees.owner(project, repository, plan.branch))
          throw new Error("The approved executable has a worktree reserved by another run");
        const location = prepare(repo.path, plan, false);
        gitWorktrees.record(plan);
        transition(
          snapshot,
          snapshot.state,
          snapshot.ordinal,
          flags,
          "git.worktree.prepared",
          actorId,
          plan,
          time().toISOString(),
        );
        return { ...plan, path: location.path };
      });
    },
    prepareCommit(
      actorId: string,
      project: string,
      runId: string,
      repository: string,
      message: string,
      prepare: (
        repositoryPath: string,
        plan: GitWorktree,
        workItem: Run["workItem"],
        at: string,
        prior?: GitCommitCandidate,
      ) => GitCommitCandidate,
    ) {
      return writeTransaction(db, () => {
        const { snapshot, row, flags } = decode(id.parse(runId));
        if (snapshot.projectId !== project) throw new Error("Workflow run is unavailable");
        if (!authority.authorize(actorId, project, "proposal.prepare"))
          throw new Error("Commit preparation requires a current project developer");
        const plan = gitWorktrees.get(project, runId, repository);
        const config = configurations.get(snapshot.configuration);
        const repo = config?.manifest.repositories.find(({ id }) => id === repository);
        if (!repo || !plan) throw new Error("Commit preparation requires an approved Git worktree");
        const prior = gitCommits.get(project, runId, repository);
        if (prior) {
          if (prior.message !== message) throw new Error("The run already has a different commit candidate");
          return prepare(repo.path, plan, snapshot.workItem, String(row.available_at), prior);
        }
        if (
          snapshot.state !== "queued" ||
          workflowStep(definition(snapshot), snapshot.step).action !== "verify-workspace"
        )
          throw new Error("Commit preparation requires the queued verification checkpoint");
        const { context, executable } = verificationApproval(snapshot);
        if (hashJson(context.ref) !== hashJson(plan.context) || hashJson(executable) !== hashJson(plan.executable))
          throw new Error("The prepared worktree does not match current execution approval");
        const candidate = gitCommitCandidate.parse(
          prepare(repo.path, plan, snapshot.workItem, String(row.available_at)),
        );
        if (hashJson(candidate.worktree) !== hashJson(plan) || candidate.message !== message)
          throw new Error("The prepared commit does not match its approved worktree");
        gitCommits.record(candidate);
        transition(
          snapshot,
          snapshot.state,
          snapshot.ordinal,
          flags,
          "git.commit.prepared",
          actorId,
          {
            repository,
            branch: plan.branch,
            commit: candidate.commit,
            diffHash: candidate.diffHash,
          },
          time().toISOString(),
        );
        return candidate;
      });
    },
    approveCommit(
      actorId: string,
      project: string,
      runId: string,
      input: {
        repository: string;
        commit: string;
        verificationEvidence: string;
      },
      finalize: (repositoryPath: string, candidate: GitCommitCandidate) => void,
    ) {
      return writeTransaction(db, () => {
        const { snapshot, row, flags } = decode(id.parse(runId));
        if (snapshot.projectId !== project) throw new Error("Workflow run is unavailable");
        controller(actorId, project, "delivery.approve");
        const candidate = gitCommits.get(project, runId, input.repository);
        const config = configurations.get(snapshot.configuration);
        const repo = config?.manifest.repositories.find(({ id }) => id === input.repository);
        if (!candidate || !repo || candidate.commit !== input.commit)
          throw new Error("The exact prepared commit candidate is required");
        const prior = gitCommits.approval(project, runId, input.repository);
        if (prior) {
          if (!matchesCommitApproval(candidate, input.verificationEvidence))
            throw new Error("The commit was approved against a different verification receipt");
          return prior;
        }
        const step = workflowStep(definition(snapshot), snapshot.step);
        if (snapshot.state === "waiting_human" && step.action === "review-delivery") {
          const assignment = reviewAssignment(step, String(row.available_at));
          if (assignment?.expired || (assignment?.assignee && assignment.assignee !== actorId))
            throw new Error("The delivery review is no longer available to this approver");
        } else if (snapshot.state !== "queued" || step.action !== "deliver-approved-work") {
          throw new Error("Commit approval requires the verified delivery checkpoint");
        }
        const { context, executable } = verificationApproval(snapshot);
        const evidenceId = lastVerification.get(runId)?.evidence_id;
        const binding =
          typeof evidenceId === "string" && receipts?.deliveryProof(project, runId, evidenceId, context.ref);
        if (
          !binding ||
          evidenceId !== input.verificationEvidence ||
          binding.repository !== input.repository ||
          binding.commit !== candidate.commit ||
          binding.baseCommit !== candidate.worktree.baseCommit ||
          binding.diffHash !== candidate.diffHash ||
          hashJson(binding.executable ?? null) !== hashJson(executable) ||
          hashJson(candidate.worktree.executable) !== hashJson(executable) ||
          hashJson(candidate.worktree.context) !== hashJson(context.ref)
        )
          throw new Error("Commit approval requires a passing verification receipt for the exact candidate");
        const deliveryStep = definition(snapshot).steps.find(({ action }) => action === "deliver-approved-work");
        const deliveryControl = deliveryStep?.control;
        const rule =
          deliveryControl?.kind === "effect" &&
          config?.manifest.policy.capabilities.find(({ id }) => id === deliveryControl.capability);
        if (
          !rule ||
          rule.kind !== "deliver" ||
          (rule.repositories && !rule.repositories.includes(input.repository)) ||
          evaluateDeliveryPaths(candidate.paths, rule.deliveryPaths).outcome !== "allow"
        )
          throw new Error("The candidate paths are not authorized by delivery policy");
        finalize(repo.path, candidate);
        const approval = gitCommitApproval.parse({
          candidate,
          verificationEvidence: evidenceId,
          approver: actorId,
          approvedAt: time().toISOString(),
        });
        gitCommits.approve(approval);
        transition(
          snapshot,
          snapshot.state,
          snapshot.ordinal,
          flags,
          "git.commit.approved",
          actorId,
          {
            repository: input.repository,
            branch: candidate.worktree.branch,
            commit: candidate.commit,
            diffHash: candidate.diffHash,
            verificationEvidence: evidenceId,
          },
          approval.approvedAt,
        );
        return approval;
      });
    },
    // Used by the local delivery adapter while holding its credential-issuance transaction.
    deliveryTarget(actorId: string, projectId: string, runId: string) {
      const { snapshot, flags } = decode(id.parse(runId));
      if (snapshot.projectId !== projectId) throw new Error("Workflow run is unavailable");
      controller(actorId, projectId, "delivery.approve");
      const step = workflowStep(definition(snapshot), snapshot.step);
      if (snapshot.state !== "queued" || step.action !== "deliver-approved-work" || step.control?.kind !== "effect")
        throw new Error("The run is not queued for approved Git delivery");
      const { authorization } = effectEvaluation(snapshot, step, step.control.capability, flags.contextReady);
      if (!authorization?.verificationBinding || !authorization.verificationEvidence)
        throw new Error("Approved delivery requires a current verification receipt");
      return {
        proof: authorization.verificationBinding,
        evidenceId: authorization.verificationEvidence,
      };
    },
    previewEffect(actorId: string, projectId: string, runId: string) {
      return readTransaction(db, () => {
        const { snapshot, flags } = decode(id.parse(runId));
        if (snapshot.projectId !== projectId) throw new Error("Workflow run is unavailable");
        if (!authority.authorize(actorId, projectId, "policy.configure"))
          throw new Error("Actor is not authorized for this workflow operation");
        const step = workflowStep(definition(snapshot), snapshot.step);
        if (step.control?.kind !== "effect") return undefined;
        const capability = step.control.capability;
        const { decision, authorization } = effectEvaluation(snapshot, step, capability, flags.contextReady);
        return {
          decision,
          capability,
          action: step.action,
          configuration: snapshot.configuration,
          policy: snapshot.policy,
          context: authorization?.bundle,
          approval: authorization?.executable,
        };
      });
    },
    authorizeEffect(
      input: Machine,
      runId: string,
      leaseId: string,
      capabilityId: string,
      delivery?: { changedPaths: readonly string[] },
    ) {
      const result = writeTransaction(db, () => {
        const { snapshot, row, flags } = decode(id.parse(runId));
        const actor = worker(input, snapshot.projectId);
        const now = time().toISOString();
        const operation = {
          phase: delivery ? ("delivery" as const) : ("dispatch" as const),
          resource: id.parse(capabilityId),
        };
        try {
          requireLease(snapshot, row, actor, id.parse(leaseId), now);
        } catch {
          recordPolicy(snapshot, actor.id, operation, policyDecision("deny", "lease_inactive"), now);
          return { error: "Current workflow lease is unavailable or expired" };
        }
        const step = workflowStep(definition(snapshot), snapshot.step);
        const { decision, authorization, deliveryPaths } = effectEvaluation(
          snapshot,
          step,
          capabilityId,
          flags.contextReady,
        );
        let observed = decision;
        if (authorization && delivery) {
          observed = authorization.verificationBinding
            ? evaluateDeliveryPaths(delivery.changedPaths, deliveryPaths)
            : policyDecision("deny", "delivery_evidence_unavailable");
        }
        recordPolicy(
          snapshot,
          actor.id,
          operation,
          observed,
          now,
          authorization,
          delivery && hashJson([...delivery.changedPaths].sort()),
        );
        if (observed.outcome !== "allow" || !authorization || step.control?.kind !== "effect") {
          const error =
            observed.reason === "step_capability_mismatch"
              ? "Workflow lease does not grant this capability"
              : observed.reason === "context_or_approval_stale"
                ? "Context Session or approval has become stale"
                : observed.reason === "delivery_evidence_unavailable"
                  ? "Delivery verification evidence is unavailable or stale"
                  : `Workflow policy denied this operation (${observed.reason})`;
          return { error };
        }
        const prepared = gitWorktrees.list(snapshot.projectId, snapshot.id);
        return {
          authorization: {
            ...authorization,
            capability: step.control.capability,
            idempotencyKey: `${snapshot.id}:${snapshot.ordinal}:${step.control.idempotencyKey}`,
            ...(prepared.length && { gitWorktrees: prepared }),
          },
        };
      });
      if (!result.authorization) throw new Error(result.error);
      return result.authorization;
    },
    complete(
      input: Machine,
      command: z.input<typeof workflowCompletion>,
      delegated?: { projectId: string; ordinal: number; version: number },
    ) {
      const request = workflowCompletion.parse(command);
      return writeTransaction(db, () => {
        const { snapshot, row, flags } = decode(request.runId);
        if (delegated && delegated.projectId !== snapshot.projectId) {
          throw new Error("Workflow run is unavailable");
        }
        const actor = worker(input, snapshot.projectId);
        return once(
          snapshot,
          actor.id,
          request.requestId,
          hashJson({
            command: "complete",
            request,
            ...(delegated && { delegated }),
          }),
          () => {
            const now = time().toISOString();
            requireLease(snapshot, row, actor, request.leaseId, now);
            const step = workflowStep(definition(snapshot), snapshot.step);
            if (
              delegated &&
              (delegated.ordinal !== snapshot.ordinal ||
                delegated.version !== snapshot.version ||
                step.control?.kind === "effect" ||
                ["discover-context", "verify-workspace"].includes(step.action))
            ) {
              throw new Error("Delegated workflow checkpoint cannot be submitted");
            }
            if (request.result.kind === "failure") {
              const dispatch =
                step.control?.kind === "effect" && request.result.code === "effect_authorization_failed"
                  ? lastEffectDecision.get(
                      snapshot.projectId,
                      snapshot.id,
                      snapshot.ordinal,
                      actor.id,
                      "dispatch",
                      step.control.capability,
                      snapshot.version,
                    )?.reason
                  : undefined;
              return fail(
                snapshot,
                step,
                flags,
                actor.id,
                dispatch === "repository_head_changed" || dispatch === "repository_head_unavailable"
                  ? dispatch
                  : request.result.code,
                now,
              );
            }
            let localDelivery: LocalDeliveryRecord | undefined;
            if (request.result.deliveryArtifact && step.action !== "deliver-approved-work")
              throw new Error("Only Git delivery can record a delivery artifact");
            if (step.control?.kind === "effect") {
              const capability = step.control.capability;
              const evaluation = effectEvaluation(snapshot, step, capability, flags.contextReady, false);
              let decision = evaluation.decision;
              if (
                evaluation.authorization &&
                evaluation.requiresRepositoryCheck &&
                lastEffectDecision.get(
                  snapshot.projectId,
                  snapshot.id,
                  snapshot.ordinal,
                  actor.id,
                  "dispatch",
                  capability,
                  snapshot.version,
                )?.outcome !== "allow"
              ) {
                decision = policyDecision("deny", "repository_head_check_missing");
              }
              const pathApproval =
                evaluation.authorization?.verificationBinding &&
                lastEffectDecision.get(
                  snapshot.projectId,
                  snapshot.id,
                  snapshot.ordinal,
                  actor.id,
                  "delivery",
                  capability,
                  snapshot.version,
                );
              if (
                evaluation.authorization?.verificationBinding &&
                (!pathApproval || pathApproval.outcome !== "allow")
              ) {
                decision = policyDecision("deny", "delivery_path_check_missing");
              }
              recordPolicy(
                snapshot,
                actor.id,
                { phase: "completion", resource: capability },
                decision,
                now,
                evaluation.authorization,
              );
              if (decision.outcome !== "allow") {
                return fail(
                  snapshot,
                  step,
                  flags,
                  actor.id,
                  decision.reason === "repository_head_check_missing" ? decision.reason : "effect_authorization_failed",
                  now,
                );
              }
              const binding = evaluation.authorization?.verificationBinding;
              if (step.action === "deliver-approved-work" && request.result.deliveryArtifact) {
                const evidenceId = evaluation.authorization?.verificationEvidence;
                if (!binding || !evidenceId || !evaluation.authorization || !receipts)
                  throw new Error("Approved delivery requires a current verification receipt");
                localDelivery = receipts.deliveryResult(
                  snapshot.projectId,
                  snapshot.id,
                  snapshot.ordinal,
                  actor,
                  request.leaseId,
                  request.result.deliveryArtifact,
                  {
                    binding,
                    verificationEvidence: evidenceId,
                    configuration: snapshot.configuration,
                    workItem: snapshot.workItem,
                    executable: evaluation.authorization.executable,
                    changedPathsHash: pathApproval ? String(pathApproval.paths_hash) : "",
                    preparedBranch: gitWorktrees.get(snapshot.projectId, snapshot.id, binding.repository)?.branch,
                  },
                );
              }
              if (
                step.action === "deliver-approved-work" &&
                binding &&
                gitWorktrees.get(snapshot.projectId, snapshot.id, binding.repository) &&
                !localDelivery
              )
                throw new Error("Prepared Git delivery requires a trusted delivery artifact");
            }
            const { discovery, verificationEvidence, outputs } = request.result;
            if (
              (step.action === "verify-workspace") !== !!verificationEvidence ||
              (verificationEvidence && !receipts)
            ) {
              throw new Error("The verification step requires a stored trusted receipt");
            }
            const verificationResult =
              verificationEvidence &&
              receipts?.verificationResult(
                snapshot.projectId,
                snapshot.id,
                snapshot.ordinal,
                verificationEvidence,
                actor,
                request.leaseId,
              );
            if ((step.action === "discover-context") !== !!discovery) {
              throw new Error("Only the discovery step can produce a Context Session");
            }
            if (discovery && Object.hasOwn(outputs, "contextBundle")) {
              throw new Error("The runtime assigns the Context Bundle reference");
            }
            const context = discovery && readiness.open(snapshot, discovery, now);
            const nextFlags = {
              ...flags,
              approvalAccepted: false,
              changesRequested: verificationResult === "failed",
              verificationPassed: verificationResult === "passed",
              contextReady: context ? context.ready : flags.contextReady,
              contextConflicted: context ? context.conflicted : flags.contextConflicted,
            };
            if (verificationResult && verificationResult !== "passed") {
              const next = nextWorkflowStep(step, nextFlags);
              const target = next.step && workflowStep(definition(snapshot), next.step);
              if (!target || (target.action !== "discover-context" && target.terminal !== "held")) {
                stepTo.run("held", null, now, snapshot.id, snapshot.ordinal);
                return transition(
                  snapshot,
                  "held",
                  snapshot.ordinal,
                  nextFlags,
                  "verification.held",
                  actor.id,
                  { verificationEvidence, verificationResult },
                  now,
                );
              }
            }
            if (localDelivery && recordLocalDelivery)
              localDelivery = {
                ...localDelivery,
                graph: recordLocalDelivery(localDelivery),
              };
            return finish(
              snapshot,
              step,
              checkedOutputs(step, context ? { ...outputs, contextBundle: context.bundle } : outputs),
              nextFlags,
              actor.id,
              "step.completed",
              now,
              {
                ...(verificationEvidence && { verificationEvidence }),
                ...(localDelivery && { localDelivery }),
              },
            );
          },
        );
      });
    },
    feedback(actorId: string, command: z.input<typeof workflowConflictFeedback>) {
      const request = workflowConflictFeedback.parse(command);
      return writeTransaction(db, () => {
        const { snapshot, flags, row } = decode(request.checkpoint.runId);
        controller(actorId, snapshot.projectId, "ticket.approve");
        return once(snapshot, actorId, request.requestId, hashJson({ command: "conflict-feedback", request }), () => {
          const gate = workflowStep(definition(snapshot), snapshot.step);
          if (
            snapshot.state !== "waiting_human" ||
            snapshot.ordinal !== request.checkpoint.step ||
            snapshot.version !== request.checkpoint.version ||
            gate.control?.kind !== "human_review"
          )
            throw new Error("Workflow approval checkpoint has changed");
          const assignment = reviewAssignment(gate, String(row.available_at));
          if (assignment?.assignee && assignment.assignee !== actorId)
            throw new Error("Review is assigned to another actor");
          if (assignment?.expired) throw new Error("The review deadline has expired");
          if (reviewPermissions(snapshot, gate).delivery) controller(actorId, snapshot.projectId, "delivery.approve");
          if (redactSensitiveValue(request.rationale) !== request.rationale)
            throw new Error("Conflict feedback contains a restricted value");
          const audit = readiness.reviewFeedback(snapshot, request.conflict, request.reviewedContext);
          return transition(
            snapshot,
            snapshot.state,
            snapshot.ordinal,
            flags,
            "conflict.feedback",
            actorId,
            {
              rationale: request.rationale,
              conflictFeedback: conflictFeedbackRecord.parse({
                ...audit,
                disposition: request.disposition,
                rationale: request.rationale,
              }),
            },
            time().toISOString(),
          );
        });
      });
    },
    answer(actorId: string, command: z.input<typeof workflowAnswer>) {
      const request = workflowAnswer.parse(command);
      return writeTransaction(db, () => {
        const { snapshot, flags, row } = decode(request.checkpoint.runId);
        const workflow = definition(snapshot);
        const gate = workflow.steps.find((step) => step.id === snapshot.step);
        controller(actorId, snapshot.projectId, "ticket.approve");
        return once(snapshot, actorId, request.requestId, hashJson({ command: "answer", request }), () => {
          if (
            snapshot.state !== "waiting_human" ||
            snapshot.ordinal !== request.checkpoint.step ||
            snapshot.version !== request.checkpoint.version ||
            gate?.control?.kind !== "human_review"
          ) {
            throw new Error("Workflow approval checkpoint has changed");
          }
          const assignment = reviewAssignment(gate, String(row.available_at));
          if (assignment?.assignee && assignment.assignee !== actorId)
            throw new Error("Review is assigned to another actor");
          if (assignment?.expired) throw new Error("The review deadline has expired");
          const { gatesEffect, delivery } = reviewPermissions(snapshot, gate);
          if (delivery) controller(actorId, snapshot.projectId, "delivery.approve");
          if (
            request.reviewedContext &&
            !readiness.acceptsReviewPin(
              snapshot,
              request.reviewedContext,
              gatesEffect && request.decision === "approve",
            )
          )
            throw new Error("The Context Bundle changed since review began");
          if (
            request.reviewedDraft &&
            (request.decision !== "approve" || !gatesEffect || !request.reviewedContext || request.executableTicket)
          )
            throw new Error("Draft promotion requires approval of the reviewed Context Bundle");
          if (request.conflictResolution && (gate.action !== "clarify-context" || request.decision !== "approve"))
            throw new Error("Conflict resolution requires approval at the clarification checkpoint");
          const resolution = request.conflictResolution
            ? readiness.resolveConflict(snapshot, actorId, request.conflictResolution)
            : undefined;
          const audit = {
            ...(request.rationale && { rationale: request.rationale }),
            ...(request.reviewedContext && {
              context: request.reviewedContext,
            }),
            ...(request.reviewedDraft && { draft: request.reviewedDraft }),
          };
          const now = time().toISOString();
          if (request.decision === "reject") {
            stepTo.run("held", null, now, snapshot.id, snapshot.ordinal);
            return transition(snapshot, "held", snapshot.ordinal, flags, "approval.rejected", actorId, audit, now);
          }
          const outputs = { ...request.outputs };
          let executable = request.executableTicket;
          if (request.reviewedDraft) {
            const current = reviews.inSnapshot.transaction((tx) => tx.currentReview(request.reviewedDraft!.id));
            if (!current || current.projectId !== snapshot.projectId || !visibleDraft(snapshot, current.artifact))
              throw new Error("The draft no longer matches the reviewed revision");
            const result = approveAgentTicket(
              reviews.inSnapshot,
              {
                resolve: (actor, project) =>
                  project === snapshot.projectId ? authority.approvalAuthority.resolve(actor, project) : undefined,
              },
              { id: actorId, kind: "human" },
              { decision: "approve", reviewed: request.reviewedDraft },
            );
            if (!result.ok) throw new Error(result.error.message);
            executable = result.ticket.ref;
          }
          if (request.decision === "approve" && gatesEffect) {
            if (delivery && commitApprovalPending(snapshot))
              throw new Error("The verified Git commit must be approved before delivery review");
            const earlier = delivery ? previousExecutable(snapshot) : undefined;
            if (earlier && (!executable || hashJson(earlier) !== hashJson(executable)))
              throw new Error("Delivery approval requires the ExecutableTicket used for this run");

            if (!executable || !flags.contextReady)
              throw new Error("Effect approval requires an active Context Session and approved ExecutableTicket");
            readiness.approve(snapshot, executable);
            if (gate.outputs?.includes("executableTicket")) {
              if (Object.hasOwn(outputs, "executableTicket"))
                throw new Error("The runtime assigns the ExecutableTicket output");
              outputs.executableTicket = executable;
            }
          }
          return finish(
            snapshot,
            gate,
            request.decision === "approve" ? checkedOutputs(gate, outputs) : {},
            {
              ...flags,
              approvalAccepted: request.decision === "approve",
              changesRequested: request.decision === "changes_requested",
              verificationPassed: false,
              contextReady: request.decision === "approve" && flags.contextReady,
            },
            actorId,
            resolution ? "conflict.resolved" : `approval.${request.decision}`,
            now,
            { ...audit, ...resolution },
          );
        });
      });
    },
    cancel(actorId: string, input: z.input<typeof workflowCheckpoint>) {
      const checkpoint = workflowCheckpoint.parse(input);
      return writeTransaction(db, () => {
        const { snapshot, flags } = decode(checkpoint.runId);
        controller(actorId, snapshot.projectId, "workflow.start");
        if (snapshot.actorId !== actorId) throw new Error("Only the workflow initiator can cancel this run");
        if (snapshot.state === "cancelled") return snapshot;
        if (
          snapshot.ordinal !== checkpoint.step ||
          snapshot.version !== checkpoint.version ||
          snapshot.state === "succeeded" ||
          snapshot.state === "failed"
        ) {
          throw new Error("Workflow cancellation checkpoint has changed");
        }
        const now = time().toISOString();
        stepTo.run("cancelled", null, now, snapshot.id, snapshot.ordinal);
        return transition(snapshot, "cancelled", snapshot.ordinal, flags, "run.cancelled", actorId, {}, now);
      });
    },
  };
}
