import { specArtifact } from "../../contracts/workflow-artifacts.ts";
import { fail } from "../../../cli/errors.mjs";
import {
  appendWorkflowArtifact,
  currentWorkflowArtifact,
  getWorkflowRun,
  recordWorkflowTrace,
  transitionWorkflowRun,
} from "../../persistence/workflow-run-repository.ts";
import { currentGraph } from "../../../tickets/application/context/current-graph.ts";
import { createTicket, ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";
import { loadWorkspaceConfig } from "../../../workspace/engine-config.ts";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { writeTransaction } from "../../persistence/transaction.ts";
import { requirePlanningContext } from "../context/planning-context.mjs";
import { PolicyDenial } from "../workflow/policy-denial.mjs";
import { dispatchLifecycleHook } from "../workflow/lifecycle-hooks.mjs";
import { enterTddPhase } from "./phase3-tdd.mjs";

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

function createdGroup(db, runId) {
  return db
    .prepare(
      `SELECT t.id FROM workflow_run_traces trace JOIN tickets t
    ON t.id = trace.ticket_id AND t.type = 'group'
    WHERE trace.run_id = ? AND trace.tool_name = 'workflow_group_create'
    AND trace.outcome = 'ok' ORDER BY trace.cursor LIMIT 1`,
    )
    .get(runId);
}

export function createWorkflowGroup(db, input) {
  const run = getWorkflowRun(db, input.run_id);
  if (run?.phase !== "sdd" || parentChoice(db, run)?.answer !== "create-group")
    throw new PolicyDenial("group-confirmation-required", "Confirm creation of a group for this workflow first");
  const existing = createdGroup(db, run.id);
  if (existing) return ticketWithGuidance(db, existing.id);
  if (run.ticket_id) fail("This workflow already has a task");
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
        active.ticket_id ||
        createdGroup(db, run.id) ||
        parentChoice(db, active)?.answer !== "create-group"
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

function checkedParent(db, runId, parentId, ticketId) {
  const run = runId && getWorkflowRun(db, runId);
  const selected = parentChoice(db, run);
  const standalone = !parentId && selected?.answer === "standalone";
  const created = parentId && selected?.answer === "create-group" && createdGroup(db, run.id)?.id === parentId;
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

export function parseParallelPlan(executionPlan) {
  if (typeof executionPlan !== "string" || !executionPlan.trim()) fail("Execution plan is required");
  const steps = [];
  for (const line of executionPlan.split(/\r?\n/)) {
    const match = /^- \[ \] (?:([A-Za-z0-9._:-]+)\s+)?(.+)$/.exec(line);
    if (match) {
      const [, stepId, title] = match;
      steps.push({
        step_id: stepId || `step-${steps.length + 1}`,
        title,
        depends_on: [],
        parallel_group: null,
        write_scope: [],
        acceptance_ids: [],
      });
      continue;
    }
    const field = /^\s+- (depends_on|parallel_group|write_scope|acceptance_ids):\s*(.*)$/.exec(line);
    if (!field || !steps.length) continue;
    const [, key, value] = field;
    steps.at(-1)[key] =
      key === "parallel_group"
        ? value.trim() || null
        : value
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
  }
  if (!steps.length) fail("Execution plan must contain checklist steps");
  const ids = new Map();
  for (const step of steps) {
    if (ids.has(step.step_id)) fail(`Duplicate execution plan step: ${step.step_id}`);
    ids.set(step.step_id, step);
    if (step.write_scope.some((path) => path.split(/[\\/]/).some((part) => !part || part === "." || part === "..")))
      fail("Invalid write scope");
    if (step.parallel_group && !step.write_scope.length) fail("Parallel steps require an explicit write scope");
  }
  const visited = new Set();
  const visiting = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    if (visiting.has(id)) fail("Dependency cycle in execution plan");
    const step = ids.get(id);
    if (!step) fail("Unknown dependency: " + id);
    visiting.add(id);
    for (const dependency of step.depends_on) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const step of steps) visit(step.step_id);
  const groups = new Map();
  for (const step of steps) {
    if (!step.parallel_group) continue;
    const paths = groups.get(step.parallel_group) ?? [];
    for (const path of step.write_scope) {
      if (paths.some((other) => path === other || path.startsWith(other + "/") || other.startsWith(path + "/")))
        fail("Parallel write scopes overlap");
    }
    groups.set(step.parallel_group, [...paths, ...step.write_scope]);
  }
  return steps;
}

export function compactSpecArtifact({ runId, specification, plan, sourceRefs = [] }) {
  if (typeof specification !== "string" || !specification.trim())
    fail("Specification is required before the execution plan");
  const steps = parseParallelPlan(plan);
  return {
    schema_version: 1,
    kind: "spec_artifact",
    run_id: runId,
    source_refs: sourceRefs,
    specification_excerpt: specification.trim().slice(0, 4000),
    plan_steps: steps,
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
    const spec = latest("specification");
    const plan = latest("execution_plan");
    if (!spec || !plan || spec.id >= plan.id) fail("Save the specification before the execution plan");
    const artifact = compactSpecArtifact({
      runId: run.id,
      specification: ticket.specification,
      plan: ticket.execution_plan,
      sourceRefs: [`specification:${spec.id}`, `execution_plan:${plan.id}`],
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
      `${ticket.id}:${spec.id}:${plan.id}`,
      config.approvals.sdd_review,
      hooks,
    );
    if (["waiting", "rejected"].includes(gate.state))
      return { run_id: run.id, phase: run.phase, revision: run.revision, gate };
    dispatchLifecycleHook(hooks, "beforePhaseTransition", {});
    const worktree = enterTddPhase(db, run, ticket, workspaceRoot, config, gate);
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
        worktree: {
          repository: worktree.repository,
          checkout: worktree.checkout,
          branch: worktree.branch,
          base_commit: worktree.commit,
        },
      }),
      artifact.source_refs,
    );
    dispatchLifecycleHook(hooks, "onPhaseExit", {});
    const receipt = transitionWorkflowRun(db, run.id, input.command_id, input.expected_revision, id);
    db.prepare("UPDATE workflow_runs SET gate_state = NULL WHERE id = ?").run(run.id);
    dispatchLifecycleHook(hooks, "onPhaseEnter", { phase: receipt.to_phase });
    return receipt;
  });
}
