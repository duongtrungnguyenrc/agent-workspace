import { tddReport } from "../../contracts/workflow-artifacts.ts";
import { fail } from "../../../cli/errors.mjs";
import {
  inConfiguredSource,
  inspectTicketGitWorktree,
  prepareTicketGitWorktree,
  readTicketWorktreeCandidate,
} from "../../filesystem/git-delivery.ts";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { persistTicketApproval } from "../../../tickets/persistence/ticket-approval.ts";
import {
  currentVerification,
  refreshHierarchy,
  requireVerifiedScope,
  ticketWithGuidance,
} from "../../../tickets/application/ticket-service.mjs";
import { advanceAgentExecution, currentAgentExecution, openAgentExecution } from "../execution/agent-execution.mjs";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { loadWorkspaceConfig } from "../../../workspace/engine-config.ts";
import { currentGraph } from "../../../tickets/application/context/current-graph.ts";
import { writeTransaction } from "../../persistence/transaction.ts";
import {
  appendWorkflowArtifact,
  currentWorkflowArtifact,
  getWorkflowRun,
  recordWorkflowTrace,
  transitionWorkflowRun,
} from "../../persistence/workflow-run-repository.ts";
import { dispatchLifecycleHook } from "../workflow/lifecycle-hooks.mjs";
import {
  requireCurrentExternalContracts,
  requireFeatureTaskRevisions,
} from "../../../tickets/application/managed-ticket-plan.mjs";

export function enterTddPhase(db, run, ticket, workspace, config, gate, recovery) {
  const planning = ticket.events.findLast((event) => event.type === "ticket.planning_context_delivered");
  const source = planning?.payload;
  if (!source?.head || source.next || !inConfiguredSource(config.sources, source.checkout))
    fail("TDD requires a planned repository in workspace sources");
  let worktree;
  try {
    if (recovery) {
      const previous = recovery.worktree;
      if (source.checkout !== previous.repository)
        fail("Replanning must use the bound Git root. Use a linked task for a different repository.");
      inspectTicketGitWorktree(workspace, previous);
      worktree = { ...previous, commit: previous.base_commit };
    } else {
      worktree = prepareTicketGitWorktree(workspace, source.checkout, ticket.id, run.id, source.head);
    }
  } catch (error) {
    fail("Unable to provision the planned ticket worktree: " + error.message);
  }
  const stamp = new Date().toISOString();
  if (gate.state === "skipped_by_config" && !ticket.user_reviewed) {
    persistTicketApproval(db, ticket.id, "runtime", "SDD review skipped by the workspace configuration", stamp);
  }
  const current = ticketWithGuidance(db, ticket.id);
  const approval = current.events.findLast((event) => event.type === "ticket.approved");
  if (!approval || current.approved_knowledge_revision_id !== current.knowledge_revisions[0]?.revision_id)
    fail("TDD entry requires current plan authority");
  advanceAgentExecution(
    db,
    openAgentExecution(db, current, {
      event: approval.id,
      revision: current.approved_knowledge_revision_id,
    }),
    "start",
  );
  db.prepare("UPDATE tickets SET status = 'in_progress', updated_at = ? WHERE id = ?").run(stamp, ticket.id);
  appendTicketEvent(
    db,
    ticket.id,
    "ticket.implementation_started",
    {
      run_id: run.id,
      worktree: worktree.checkout,
      repository: worktree.repository,
      branch: worktree.branch,
      commit: worktree.commit,
      sdd_review: gate.state,
    },
    "runtime",
    stamp,
  );
  return worktree;
}

export function currentTddEvents(ticket, runId) {
  const reopened = ticket.events.findLast(
    (event) => event.type === "ticket.sdd_reopened" && event.payload.run_id === runId,
  );
  return ticket.events.filter(
    (event) => event.actor === "runtime" && event.payload.run_id === runId && event.id > (reopened?.id ?? 0),
  );
}

export function recordTddToolProgress(db, ticketId, runId, stepId, toolCallId, result) {
  const key = `${runId}:${stepId}:${toolCallId}`;
  const exists = db
    .prepare("SELECT 1 FROM ticket_events WHERE ticket_id = ? AND type = ? AND json_extract(payload, '$.key') = ?")
    .get(ticketId, "ticket.tdd_progress", key);
  if (exists) return false;
  appendTicketEvent(
    db,
    ticketId,
    "ticket.tdd_progress",
    { key, run_id: runId, step_id: stepId, tool_call_id: toolCallId, result },
    "runtime",
  );
  return true;
}

export function createTddReport(runId, steps) {
  if (!runId || !Array.isArray(steps) || steps.length === 0) fail("TDD report requires a run and at least one step");
  return { schema_version: 1, kind: "tdd_report", run_id: runId, steps };
}

export function assertTddExit(report) {
  if (!report || report.kind !== "tdd_report" || !Array.isArray(report.steps) || report.steps.length === 0)
    fail("TDD exit requires a complete TDDReport");
  for (const step of report.steps) {
    if (!step.red || !step.green || !step.refactor || !step.passed)
      fail(`TDD exit blocked until ${step.step_id} has Red, Green, Refactor and passing evidence`);
  }
  return true;
}

export function finishTdd(db, input) {
  return writeTransaction(db, () => {
    const run = getWorkflowRun(db, input.run_id);
    if (!run?.ticket_id || run.phase !== "tdd") fail("Workflow run is not executing TDD");
    if (run.revision !== input.expected_revision) fail("Workflow run revision is stale");
    const { config, config_revision } = loadWorkspaceConfig(workspaceRoot);
    if (config_revision !== run.workspace_config_revision) fail("Workspace configuration changed. Refresh scope.");
    const spec = currentWorkflowArtifact(db, run);
    const ticket = ticketWithGuidance(db, run.ticket_id);
    if (
      ticket.status !== "in_progress" ||
      !ticket.plan_steps.length ||
      ticket.plan_steps.some((step) => step.status !== "completed")
    )
      fail("Complete all TDD plan steps before entering Deliver");
    if (
      spec?.kind !== "spec_artifact" ||
      !spec.payload.worktree ||
      spec.payload.knowledge_revision_id !== ticket.knowledge_revisions[0]?.revision_id ||
      spec.payload.plan_revision_id !== ticket.approved_revision_id
    )
      fail("The approved TDD scope changed");
    const children = currentTddEvents(ticket, run.id);
    requireFeatureTaskRevisions(db, spec.payload);
    requireCurrentExternalContracts(db, ticket, spec.payload, config.sources, workspaceRoot);
    if (
      children.some(
        (event) =>
          event.type === "ticket.child_prepared" &&
          !children.some(
            (result) => result.type === "ticket.child_integrated" && result.payload.step_id === event.payload.step_id,
          ),
      )
    )
      fail("Integrate all assigned child commits before entering Deliver");
    const execution = currentAgentExecution(db, ticket);
    const verification = currentVerification(ticket);
    const cycle = ticket.events.findLast(
      (event) =>
        ["ticket.tdd_started", "ticket.tdd_executed"].includes(event.type) &&
        event.payload.execution_id === execution?.id,
    );
    if (
      !verification ||
      cycle?.type !== "ticket.tdd_executed" ||
      cycle.actor !== "runtime" ||
      cycle.payload.valid !== true ||
      cycle.id >= verification.id ||
      cycle.payload.commit !== verification.payload.commit ||
      cycle.payload.assignment_id !== verification.payload.assignment_id ||
      cycle.payload.context_fingerprint !== verification.payload.context_fingerprint
    )
      fail("Deliver requires current native Red, Green, Refactor and passing verification evidence");
    if (currentGraph(db, ticket.id).check.state !== "clear") fail("Resolve current conflicts before entering Deliver");
    requireVerifiedScope(db, ticket, verification);
    let commit;
    try {
      commit = readTicketWorktreeCandidate(workspaceRoot, spec.payload.worktree);
    } catch (error) {
      fail("Deliver requires the clean, provisioned ticket worktree: " + error.message);
    }
    if (commit !== verification.payload.commit) fail("The Git candidate changed after verification");
    if (spec.payload.integration) {
      const proof = cycle.payload.integration;
      if (proof?.artifact_id !== spec.id || proof.commit !== commit)
        fail("Deliver requires integrated native checks on the current candidate");
      const checks = new Set(proof.checks.map(({ id }) => id));
      if (spec.payload.integration.checks.some(({ id }) => !checks.has(id)))
        fail("Deliver requires all planned contract, regression and feature checks");
      if (
        spec.payload.subprojects &&
        spec.payload.plan_steps.some(({ step_id }) => !proof.children.some((child) => child.step_id === step_id))
      )
        fail("Deliver requires native replay of every scoped child on the integrated candidate");
    }
    if (
      ticket.events.some(
        (event) =>
          event.type === "ticket.delivery_review_decided" &&
          event.actor === "user" &&
          event.payload.run_id === run.id &&
          event.payload.commit === commit &&
          event.payload.state === "rejected",
      )
    )
      fail("Review rejected this Git candidate. Verify a revised candidate before delivery.");
    const hooks = {
      onTraceEvent: (trace) =>
        recordWorkflowTrace(db, run.id, {
          ...trace,
          phase_id: trace.hook_event === "onPhaseEnter" ? "deliver" : "tdd",
          ticket_id: ticket.id,
        }),
    };
    dispatchLifecycleHook(hooks, "beforePhaseTransition", {});
    if (spec.payload.feature) {
      // The coordinator stays in_progress until the provider publishes a PR.
      appendTicketEvent(
        db,
        spec.payload.feature.ticket_id,
        "ticket.feature_integration_verified",
        {
          run_id: run.id,
          coordinator_ticket_id: ticket.id,
          commit,
          knowledge_revision_id: spec.payload.feature.knowledge_revision_id,
        },
        "runtime",
      );
    }
    const report = tddReport.parse({
      schema_version: 1,
      kind: "tdd_report",
      run_id: run.id,
      ticket_id: ticket.id,
      commit,
      worktree: spec.payload.worktree,
      steps: spec.payload.plan_steps.map((step) => ({ step_id: step.step_id, status: "completed" })),
      tdd_event_id: cycle.id,
      verification_event_id: verification.id,
      ...(spec.payload.feature && {
        feature: spec.payload.feature,
        task_ids: spec.payload.plan_steps.map((step) => step.ticket_id),
      }),
    });
    const id = appendWorkflowArtifact(db, run.id, run.phase, report.kind, report, [
      `artifact:${spec.id}`,
      `ticket-event:${cycle.id}`,
      `ticket-event:${verification.id}`,
    ]);
    dispatchLifecycleHook(hooks, "onPhaseExit", {});
    const receipt = transitionWorkflowRun(db, run.id, input.command_id, input.expected_revision, id);
    if (spec.payload.feature) refreshHierarchy(db, spec.payload.feature.ticket_id);
    dispatchLifecycleHook(hooks, "onPhaseEnter", {});
    return receipt;
  });
}
