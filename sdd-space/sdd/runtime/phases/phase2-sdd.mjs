import { managedWorkflowPlan, parseParallelPlan } from "../../../tickets/application/managed-ticket-plan.mjs";
import { specArtifact } from "../../contracts/workflow-artifacts.ts";
import { fail } from "../../../cli/errors.mjs";
import {
  appendWorkflowArtifact,
  currentWorkflowArtifact,
  currentWorkflowReplan,
  getWorkflowRun,
  invalidateSddReview,
  recordWorkflowTrace,
  transitionWorkflowRun,
} from "../../persistence/workflow-run-repository.ts";
import { currentGraph } from "../../../tickets/application/context/current-graph.ts";
import {
  createTicket,
  ensureFeatureTask,
  refreshHierarchy,
  ticketWithGuidance,
} from "../../../tickets/application/ticket-service.mjs";
import { loadWorkspaceConfig } from "../../../workspace/engine-config.ts";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { reconcileReplannedSteps } from "../../../tickets/persistence/ticket-plan.ts";
import { persistTicketApproval } from "../../../tickets/persistence/ticket-approval.ts";
import { writeTransaction } from "../../persistence/transaction.ts";
import { requirePlanningContext } from "../context/planning-context.mjs";
import { PolicyDenial } from "../workflow/policy-denial.mjs";
import { dispatchLifecycleHook } from "../workflow/lifecycle-hooks.mjs";
import { enterTddPhase } from "./phase3-tdd.mjs";
import { readTicketWorktreeCandidate } from "../../filesystem/git-delivery.ts";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";

export { parseParallelPlan };

function replanScope(db, run) {
  const row = db
    .prepare(
      `SELECT cursor, payload_json FROM workflow_run_traces
     WHERE run_id = ? AND tool_name = 'workflow-scope-confirm' AND outcome = 'ok'
       AND json_extract(payload_json, '$.run_revision') = ? ORDER BY cursor DESC LIMIT 1`,
    )
    .get(run.id, run.revision);
  return row && { ...JSON.parse(row.payload_json), cursor: row.cursor };
}

export function confirmReplanScope(db, { run_id, expected_revision, scope }) {
  return writeTransaction(db, () => {
    const run = getWorkflowRun(db, run_id);
    if (!run?.ticket_id || run.revision !== expected_revision || !currentWorkflowReplan(db, run))
      fail("Scope confirmation requires the current reopened SDD revision");
    if (!["standalone", "create-group"].includes(scope)) {
      if (!/^SDD-[1-9]\d*$/.test(scope ?? "")) fail("Use standalone, create-group or SDD-<id>");
      const parent = ticketWithGuidance(db, Number(scope.slice(4)));
      if (!["group", "feature"].includes(parent.type)) fail("Select a group or feature ticket");
    }
    const previous = replanScope(db, run);
    if (previous?.answer === scope) return { run_id, revision: run.revision, scope };
    invalidateSddReview(db, run.ticket_id);
    recordWorkflowTrace(db, run.id, {
      phase_id: "sdd",
      hook_event: "afterToolCall",
      tool_name: "workflow-scope-confirm",
      ticket_id: run.ticket_id,
      outcome: "ok",
      payload: { run_revision: run.revision, actor: "user", answer: scope, decided_at: new Date().toISOString() },
    });
    return { run_id, revision: run.revision, scope };
  });
}

export function requireParentDecision(db, runId, parentId, ticketId = null) {
  return checkedParent(db, runId, parentId, ticketId).run;
}

function parentChoice(db, run) {
  if (!run) return null;
  const artifact = currentWorkflowArtifact(db, run);
  const selected = artifact?.payload.clarification_decisions?.find(
    (d) => d.question === "Select scope" && d.actor === "user",
  );
  if (selected) return selected;
  const recovery = currentWorkflowReplan(db, run);
  if (recovery && artifact?.kind === "spec_artifact") {
    const confirmed = replanScope(db, run);
    if (confirmed) return confirmed;
    const { parent_id, decided_at } = artifact.payload.parent_decision;
    return { actor: "user", answer: parent_id ? "SDD-" + parent_id : "standalone", decided_at };
  }
  const intake = db
    .prepare(
      `SELECT confirmed_ticket_id, pending_context FROM runtime_intakes
    WHERE json_extract(pending_context, '$.run_id') = ?`,
    )
    .get(run.id);
  if (!intake) return null;
  const pending = JSON.parse(intake.pending_context);
  if (intake.confirmed_ticket_id)
    return {
      actor: "user",
      answer: "SDD-" + intake.confirmed_ticket_id,
      decided_at: pending.confirmed_at ?? run.updated_at,
    };
  if (pending.group_creation?.actor === "user") return { ...pending.group_creation, answer: "create-group" };
  if (pending.standalone?.actor === "user") return { ...pending.standalone, answer: "standalone" };
  return null;
}

function createdGroup(db, runId, scopeCursor = 0) {
  return db
    .prepare(
      `SELECT t.id FROM workflow_run_traces trace JOIN tickets t
    ON t.id = trace.ticket_id AND t.type = 'group'
    WHERE trace.run_id = ? AND trace.tool_name = 'workflow_group_create'
    AND trace.outcome = 'ok' AND trace.cursor > ? ORDER BY trace.cursor LIMIT 1`,
    )
    .get(runId, scopeCursor);
}

export function createWorkflowGroup(db, input) {
  const run = getWorkflowRun(db, input.run_id);
  const choice = parentChoice(db, run);
  if (run?.phase !== "sdd" || choice?.answer !== "create-group")
    throw new PolicyDenial("group-confirmation-required", "Confirm creation of a group for this workflow first");
  const existing = createdGroup(db, run.id, choice.cursor);
  if (existing) return ticketWithGuidance(db, existing.id);
  if (run.ticket_id && !choice.cursor) fail("This workflow already has a task");
  return createTicket(
    db,
    {
      title: input.title,
      type: "group",
      source_type: "workflow_group",
      source_id: run.id,
      actor: "agent",
    },
    (group) => {
      const active = getWorkflowRun(db, run.id);
      if (
        active?.phase !== "sdd" ||
        active.revision !== run.revision ||
        createdGroup(db, run.id, choice.cursor) ||
        parentChoice(db, active)?.answer !== "create-group" ||
        parentChoice(db, active)?.cursor !== choice.cursor
      )
        fail("Group selection changed. Refresh this workflow.");
      recordWorkflowTrace(db, run.id, {
        phase_id: "sdd",
        hook_event: "afterToolCall",
        tool_name: "workflow_group_create",
        ticket_id: group.id,
        outcome: "ok",
      });
    },
  );
}

export function createWorkflowFeatureTask(db, input) {
  const run = getWorkflowRun(db, input.run_id);
  if (run?.phase !== "sdd" || !run.ticket_id)
    fail("Bind the feature integration task before creating implementation tasks");
  const coordinator = ticketWithGuidance(db, run.ticket_id);
  const featureId = coordinator.parent_id;
  if (!featureId || input.parent_id !== featureId) fail("Use the integration task's feature as parent");
  return ensureFeatureTask(db, featureId, input.task_key, input, () => {
    const active = getWorkflowRun(db, run.id);
    if (
      active?.phase !== "sdd" ||
      active.revision !== run.revision ||
      active.ticket_id !== coordinator.id ||
      loadWorkspaceConfig(workspaceRoot).config_revision !== run.workspace_config_revision
    )
      fail("Refresh the current SDD workflow");
    checkedParent(db, active.id, featureId, coordinator.id);
  });
}

function checkedParent(db, runId, parentId, ticketId) {
  const run = runId && getWorkflowRun(db, runId);
  const selected = parentChoice(db, run);
  const standalone = !parentId && selected?.answer === "standalone";
  const created =
    parentId && selected?.answer === "create-group" && createdGroup(db, run.id, selected.cursor)?.id === parentId;
  const linked = parentId && selected?.answer === "SDD-" + parentId;
  if (run?.phase !== "sdd" || run.ticket_id !== ticketId || (!standalone && !created && !linked))
    throw new PolicyDenial(
      "group-confirmation-required",
      "Confirm the existing group, group creation, or standalone scope before creating a ticket",
    );
  if (parentId && currentGraph(db, parentId).check.state !== "clear")
    throw new PolicyDenial("conflict-unresolved", "Resolve current conflicts with ask_user before creating a ticket");
  return {
    run,
    decision: {
      mode: standalone ? "standalone" : "link",
      parent_id: parentId ?? null,
      decided_by: "user",
      decided_at: selected.decided_at,
    },
  };
}

export function compactSpecArtifact({
  runId,
  specification,
  plan,
  sourceRefs = [],
  layout,
  integration,
  tasks,
  feature,
}) {
  if (typeof specification !== "string" || !specification.trim())
    fail("Specification is required before the execution plan");
  const steps = tasks ?? parseParallelPlan(plan, layout);
  return {
    schema_version: 1,
    kind: "spec_artifact",
    run_id: runId,
    source_refs: sourceRefs,
    specification_excerpt: specification.trim().slice(0, 4000),
    plan_steps: steps,
    ...(layout && { subprojects: layout }),
    ...(integration && { integration }),
    ...(feature && { feature }),
  };
}

function sddReview(db, run, ticket, plan, targetRef, required, hooks) {
  const gate = db
    .prepare(
      `SELECT id, target_ref, state FROM workflow_run_gates
    WHERE run_id = ? AND gate_name = 'sdd_review' ORDER BY id DESC LIMIT 1`,
    )
    .get(run.id);
  if (gate && gate.target_ref !== targetRef) {
    db.prepare("UPDATE workflow_run_gates SET state = 'superseded' WHERE id = ?").run(gate.id);
  }
  const decision = ticket.events.findLast(
    (event) => event.actor === "user" && ["ticket.approved", "ticket.plan_changes_requested"].includes(event.type),
  );
  const approved =
    ticket.user_reviewed &&
    ticket.approved_revision_id === plan.id &&
    decision?.type === "ticket.approved" &&
    decision.payload.approved_revision_id === plan.id &&
    decision.payload.knowledge_revision_id === ticket.knowledge_revisions[0]?.revision_id;
  const rejected = decision?.type === "ticket.plan_changes_requested" && decision.created_at >= plan.created_at;
  const state = !required ? "skipped_by_config" : approved ? "approved" : rejected ? "rejected" : "waiting";
  if (gate?.target_ref !== targetRef || gate.state !== state) {
    db.prepare(
      `INSERT INTO workflow_run_gates (run_id, phase, gate_name, state, revision, target_ref, created_at)
      VALUES (?, 'sdd', 'sdd_review', ?, ?, ?, datetime('now'))`,
    ).run(run.id, state, run.revision, targetRef);
    dispatchLifecycleHook(hooks, "onHumanGate", { state, target_ref: targetRef });
    db.prepare("UPDATE workflow_runs SET gate_state = ? WHERE id = ?").run(state, run.id);
  }
  return { name: "sdd_review", state, target_ref: targetRef };
}

export function checkSddPlan(db, runId, root = workspaceRoot) {
  const run = getWorkflowRun(db, runId);
  if (run?.phase !== "sdd" || !run.ticket_id) fail("Plan validation requires a bound SDD task");
  const ticket = ticketWithGuidance(db, run.ticket_id);
  const { issues, tasks } = managedWorkflowPlan(db, ticket, loadWorkspaceConfig(root).config, root);
  return { run_id: run.id, ticket_id: run.ticket_id, valid: issues.length === 0, issues, ...(tasks && { tasks }) };
}

export function finishSdd(db, input) {
  return writeTransaction(db, () => {
    const run = getWorkflowRun(db, input.run_id);
    if (!run?.ticket_id || run.phase !== "sdd") fail("SDD requires a bound task");
    if (run.revision !== input.expected_revision) fail("Workflow run revision is stale");
    const { config, config_revision } = loadWorkspaceConfig(workspaceRoot);
    if (config_revision !== run.workspace_config_revision) fail("Workspace configuration changed. Refresh scope.");
    const ticket = ticketWithGuidance(db, run.ticket_id);
    if (ticket.type !== "task" || ["cancelled", "closed", "hold"].includes(ticket.status))
      fail("An active task is required");
    const { decision } = checkedParent(db, run.id, ticket.parent_id, ticket.id);
    requirePlanningContext(db, ticket);
    if (currentGraph(db, ticket.id).check.state !== "clear") fail("Resolve current conflicts before starting TDD");
    const latest = (kind) =>
      db
        .prepare(
          `SELECT id, created_at FROM ticket_revisions
      WHERE ticket_id = ? AND kind = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(ticket.id, kind);
    const localSpec = latest("specification");
    const plan = latest("execution_plan");
    const { issues, layout, integration, tasks, feature } = managedWorkflowPlan(db, ticket, config, workspaceRoot);
    if (issues.length) fail("Fix the managed ticket template:\n" + issues.join("\n"));
    const featureTicket = feature && ticketWithGuidance(db, feature.ticket_id);
    const spec = featureTicket?.revisions.findLast((item) => item.kind === "specification") ?? localSpec;
    if (!spec) fail("Save the current specification before approving execution plans");
    const artifact = compactSpecArtifact({
      runId: run.id,
      specification: featureTicket?.specification ?? ticket.specification,
      plan: ticket.execution_plan,
      sourceRefs: [`specification:${spec.id}`, `execution_plan:${plan.id}`],
      layout,
      integration,
      tasks,
      feature,
    });
    const hooks = {
      onTraceEvent: (trace) =>
        recordWorkflowTrace(db, run.id, {
          ...trace,
          phase_id: trace.hook_event === "onPhaseEnter" ? trace.payload.phase : run.phase,
          ticket_id: ticket.id,
          ...(trace.hook_event === "onHumanGate" && { gate_name: "sdd_review" }),
        }),
    };
    const gate = sddReview(
      db,
      run,
      ticket,
      plan,
      [
        ticket.id,
        spec.id,
        plan.id,
        run.revision,
        ticket.knowledge_revisions[0]?.revision_id,
        ...(tasks ? [feature.knowledge_revision_id, ...tasks.map((task) => task.plan_revision_id)] : []),
      ].join(":"),
      config.approvals.sdd_review,
      hooks,
    );
    if (["waiting", "rejected"].includes(gate.state))
      return { run_id: run.id, phase: run.phase, revision: run.revision, gate };
    if (!config.approvals.sdd_review) {
      const stamp = new Date().toISOString();
      for (const task of tasks ?? []) {
        const child = ticketWithGuidance(db, task.ticket_id);
        if (
          child.approved_revision_id !== task.plan_revision_id ||
          child.approved_knowledge_revision_id !== task.knowledge_revision_id
        )
          persistTicketApproval(db, child.id, "runtime", "SDD review skipped by the workspace configuration", stamp);
      }
    }
    dispatchLifecycleHook(hooks, "beforePhaseTransition", {});
    const previousSpec = currentWorkflowReplan(db, run) ? currentWorkflowArtifact(db, run) : undefined;
    const recovery = previousSpec?.payload;
    const worktree = enterTddPhase(db, run, ticket, workspaceRoot, config, gate, recovery);
    if (recovery) reconcileReplannedSteps(db, ticket, recovery, spec.id, artifact.plan_steps);
    const checkout = {
      repository: worktree.repository,
      checkout: worktree.checkout,
      branch: worktree.branch,
      base_commit: worktree.commit,
    };
    const id = appendWorkflowArtifact(
      db,
      run.id,
      run.phase,
      artifact.kind,
      specArtifact.parse({
        ...artifact,
        ticket_id: ticket.id,
        parent_decision: decision,
        spec_revision_id: spec.id,
        plan_revision_id: plan.id,
        knowledge_revision_id: ticket.knowledge_revisions[0]?.revision_id,
        worktree: checkout,
        ...(layout && { integration_base: readTicketWorktreeCandidate(workspaceRoot, checkout) }),
        ...(layout && recovery?.subprojects && { previous_spec_id: previousSpec.id }),
      }),
      artifact.source_refs,
    );
    if (feature) {
      appendTicketEvent(
        db,
        feature.ticket_id,
        "ticket.feature_workflow_bound",
        {
          run_id: run.id,
          coordinator_ticket_id: ticket.id,
          task_ids: tasks.map((task) => task.ticket_id),
          spec_revision_id: feature.knowledge_revision_id,
        },
        "runtime",
      );
      refreshHierarchy(db, feature.ticket_id);
    }
    dispatchLifecycleHook(hooks, "onPhaseExit", {});
    const receipt = transitionWorkflowRun(db, run.id, input.command_id, input.expected_revision, id);
    db.prepare("UPDATE workflow_runs SET gate_state = NULL WHERE id = ?").run(run.id);
    dispatchLifecycleHook(hooks, "onPhaseEnter", { phase: receipt.to_phase });
    return receipt;
  });
}
