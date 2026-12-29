import { currentGraph } from "../../tickets/application/context/current-graph.ts";
import { conflictNext } from "../../tickets/application/context/current-knowledge.mjs";
import { randomUUID } from "node:crypto";
import { fail } from "../../cli/errors.mjs";
import {
  assignTicketAgent,
  ticketAgentHook,
  ticketAssignmentKnowledge,
  ticketAssignmentSkill,
  ticketAssignmentSource,
} from "../../tickets/application/context/agent-assignment.mjs";
import { ticketAgentContext } from "../../tickets/application/context/agent-context.mjs";
import { findTicket } from "../../tickets/persistence/ticket-read.mjs";
import { smartSearch, ticketWithGuidance } from "../../tickets/application/ticket-service.mjs";
import { LiteralCommandValue } from "../../workspace/command-values.mjs";
import { readTransaction, writeTransaction } from "../persistence/transaction.ts";
import { confirmRuntimeIntake, findRuntimeIntake, insertRuntimeIntake } from "../persistence/execution-repository.mjs";
import { deliverPlanningContext, enrollRuntimeWork } from "./context/planning-context.mjs";
import { agentExecutionEvidence } from "./execution/agent-execution.mjs";
import { loadWorkspaceConfig } from "../../workspace/engine-config.ts";
import {
  activeTicketWorkflowRun,
  appendWorkflowArtifact,
  openWorkflowRun,
  getWorkflowRun,
} from "../persistence/workflow-run-repository.ts";
import { resumeRun } from "./phases/phase1-intake.mjs";
import { workspaceRoot } from "../../workspace/paths.mjs";
import { allowedToolsForPhase } from "./workflow/tool-guardrails.mjs";

const intakeCandidateLimit = 5;

export { assignTicketAgent, ticketAgentHook, ticketAssignmentKnowledge, ticketAssignmentSkill, ticketAssignmentSource };
export { recordAgentNativeEvent } from "../../tickets/application/context/agent-assignment.mjs";
export {
  moveAgentTicket,
  moveTicket,
  start as startImplementation,
} from "../../tickets/application/ticket-service.mjs";
export { assignmentContextCategories } from "./context/assignment-context.mjs";

export { agentAssignmentEnvironment } from "./assignment-environment.mjs";
export function loadAgentContext(db, id, options) {
  if (options.assignment_token) return ticketAgentHook(db, id, { ...options, event: "step-resume" });
  if (options.categories !== undefined) fail("Context categories require an agent assignment token");
  if (options.role === "planning") return deliverPlanningContext(db, id, options);
  return ticketAgentContext(db, id, options);
}

export function graphPromptContext(db, prompt, sessionRunId) {
  if (typeof prompt !== "string" || !prompt.trim()) fail("Work prompt is required for graph intake");
  const ids = [...new Set([...prompt.matchAll(/\bSDD-([1-9]\d*)\b/gi)].map((match) => Number(match[1])))];
  if (ids.some((id) => !Number.isSafeInteger(id))) fail("Invalid SDD ticket ID in work prompt");
  return writeTransaction(db, () => {
    const requested = prompt.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i);
    if (requested) {
      const active = getWorkflowRun(db, requested[0].toLowerCase());
      if (active && active.phase !== "completed") return resumeRun(db, active);
    }
    if (ids.length === 1) {
      const active = db
        .prepare("SELECT id FROM workflow_runs WHERE ticket_id = ? AND phase != 'completed'")
        .all(ids[0]);
      if (active.length === 1) return resumeRun(db, getWorkflowRun(db, active[0].id));
      if (active.length > 1) fail("Multiple active runs. Select a run ID to resume.");
    }
    if (!requested && !ids.length && !/^\s*(?:new request|new workflow|yêu cầu mới)\s*:/iu.test(prompt)) {
      const sessionRun = sessionRunId && getWorkflowRun(db, sessionRunId);
      if (sessionRun && sessionRun.phase !== "completed") {
        const checkpoint = resumeRun(db, sessionRun);
        const handle = checkpoint.artifact?.payload.intake_id;
        const selected = handle && findRuntimeIntake(db, handle);
        const active = selected?.confirmed_ticket_id && activeTicketWorkflowRun(db, selected.confirmed_ticket_id);
        return active && active.id !== sessionRun.id ? resumeRun(db, active) : checkpoint;
      }
    }
    if (ids.length === 1) {
      const ticket = findTicket(db, ids[0]);
      if (ticket && ["task", "feature", "group"].includes(ticket.type)) {
        if (!ticket.user_reviewed && ticket.status === "open") enrollRuntimeWork(db, ticket);
        const task = ticket.type === "task";
        const scope = confirmedScope(db, ticket);
        if (task && ticket.user_reviewed) {
          return {
            ...scope,
            ticket_id: ticket.id,
            title: ticket.title.slice(0, 160),
            next_action:
              scope.decision.action === "resolve-conflict"
                ? "Stop and assess the conflict with the owner before planning."
                : "Resume the existing managed ticket execution.",
          };
        }
        const run = openWorkflowRun(db, loadWorkspaceConfig(workspaceRoot).config_revision);
        const artifact_id = appendWorkflowArtifact(db, run.id, "intake", "intake_summary", {
          classification: "existing",
          scope: scope.scope,
          decision: scope.decision,
        });
        return {
          run_id: run.id,
          phase: run.phase,
          allowed_tools: allowedToolsForPhase(run.phase),
          artifact: {
            kind: "intake_summary",
            schema_version: 1,
            id: artifact_id,
            source_refs: [`ticket:${ticket.id}`],
          },
          ...scope,
          ...(task && { ticket_id: ticket.id }),
          title: ticket.title.slice(0, 160),
          next_action:
            scope.decision.action === "resolve-conflict"
              ? "Stop and assess the conflict with the owner before planning."
              : task
                ? "Load ticket_planning_context for a tracked path. Continue with after_event_id until planning_evidence.complete. Refresh after editing the plan before human approval."
                : "Select a task under this scope before implementation.",
        };
      }
    }
    const run = openWorkflowRun(db, loadWorkspaceConfig(workspaceRoot).config_revision);
    const candidates = ids.length === 0 ? intakeCandidates(db, prompt) : [];
    if (ids.length > 1) {
      for (const id of ids.slice(0, intakeCandidateLimit)) candidates.push({ id });
    }
    const intake_id = randomUUID();
    const context = {
      run_id: run.id,
      phase: run.phase,
      allowed_tools: allowedToolsForPhase(run.phase),
      intake_id,
      candidates,
      ...(ids.length > candidates.length && { candidate_count: ids.length }),
      decision: {
        version: 1,
        stage: "scope-pending",
        action: candidates.length ? "confirm-scope" : "request-scope",
      },
      required_inputs: ["scope"],
      next_action: candidates.length
        ? "Assess the candidate groups. Ask whether to link a suitable group or create one, then confirm scope with sdd agent-intake confirm."
        : "Search current knowledge. Assess whether to create a group or use a standalone task.",
    };
    const artifact_id = appendWorkflowArtifact(
      db,
      run.id,
      "intake",
      "intake_summary",
      context,
      candidates.map(({ id }) => `ticket:${id}`),
    );
    context.artifact = {
      kind: "intake_summary",
      schema_version: 1,
      id: artifact_id,
      source_refs: candidates.map(({ id }) => `ticket:${id}`),
    };
    insertRuntimeIntake(db, intake_id, context);
    return context;
  });
}

function loadIntakeRecord(db, id) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) {
    fail("Invalid managed intake handle");
  }
  const intake = findRuntimeIntake(db, id);
  if (!intake) fail("Managed intake not found in this workspace");
  return intake;
}

function intakeContext(db, intake) {
  if (intake.confirmed_ticket_id === null) return JSON.parse(intake.pending_context);
  const ticket = ticketWithGuidance(db, intake.confirmed_ticket_id);
  if (ticket.type !== intake.confirmed_type) fail("Confirmed scope changed type; start intake again");
  const active = ticket.type === "task" && activeTicketWorkflowRun(db, ticket.id);
  return { intake_id: intake.id, ...confirmedScope(db, ticket), ...(active && resumeRun(db, active)) };
}

function confirmedScope(db, ticket) {
  const task = ticket.type === "task";
  const check = task && currentGraph(db, ticket.id).check;
  if (check && check.state !== "clear") {
    return {
      scope: { id: ticket.id, type: ticket.type },
      decision: { version: 1, stage: "scope-confirmed", action: "resolve-conflict" },
      required_inputs: ["conflict_resolution"],
      check,
      ...conflictNext(ticket.id, check),
    };
  }
  return {
    scope: { id: ticket.id, type: ticket.type },
    decision: { version: 1, stage: "scope-confirmed", action: task ? "load-planning-context" : "select-task" },
    required_inputs: [task ? "tracked_path" : "task"],
  };
}

export function resumeAgentIntake(db, id) {
  return readTransaction(db, () => intakeContext(db, loadIntakeRecord(db, id)));
}

export function confirmAgentIntake(db, id, ticketId) {
  return writeTransaction(db, () => {
    const intake = loadIntakeRecord(db, id);
    if (intake.confirmed_ticket_id !== null) {
      if (intake.confirmed_ticket_id !== ticketId) fail("Managed intake scope is already confirmed");
      return intakeContext(db, intake);
    }
    const pending = JSON.parse(intake.pending_context);
    if (pending.standalone || pending.group_creation) fail("Managed intake scope already has a different decision");
    const candidate = pending.candidates.find(({ id }) => id === ticketId);
    if (!candidate) fail("Select a candidate from this managed intake");
    const ticket = ticketWithGuidance(db, ticketId);
    if (!["group", "feature", "task"].includes(ticket.type) || (candidate.type && candidate.type !== ticket.type)) {
      fail("Candidate is no longer an eligible scope; start intake again");
    }
    confirmRuntimeIntake(db, id, ticket);
    pending.confirmed_at = new Date().toISOString();
    db.prepare("UPDATE runtime_intakes SET pending_context = ? WHERE id = ?").run(JSON.stringify(pending), id);
    if (!ticket.user_reviewed && ticket.status === "open") enrollRuntimeWork(db, ticket);
    return intakeContext(db, loadIntakeRecord(db, id));
  });
}

export function confirmStandaloneIntake(db, id, mode = "standalone") {
  return writeTransaction(db, () => {
    const intake = loadIntakeRecord(db, id);
    const pending = JSON.parse(intake.pending_context);
    const run = pending.run_id && getWorkflowRun(db, pending.run_id);
    if (
      !["standalone", "create-group"].includes(mode) ||
      !run ||
      !["intake", "sdd"].includes(run.phase) ||
      run.ticket_id ||
      intake.confirmed_ticket_id
    )
      fail("This intake cannot be confirmed with the selected mode");
    const key = mode === "standalone" ? "standalone" : "group_creation";
    if ((pending.standalone && key !== "standalone") || (pending.group_creation && key !== "group_creation"))
      fail("Managed intake scope already has a different decision");
    if (!pending[key]) {
      pending[key] = { actor: "user", decided_at: new Date().toISOString() };
      db.prepare("UPDATE runtime_intakes SET pending_context = ? WHERE id = ?").run(JSON.stringify(pending), id);
    }
    return { run_id: run.id, mode, ...pending[key] };
  });
}

function intakeCandidates(db, prompt) {
  const query = new LiteralCommandValue(prompt.trim().slice(0, 1000));
  const parents = smartSearch(db, { query, limit: intakeCandidateLimit, parent_for: "task" }).results;
  const tasks = smartSearch(db, { query, limit: parents.length ? 1 : intakeCandidateLimit, type: "task" }).results;
  return [...parents.slice(0, intakeCandidateLimit - tasks.length), ...tasks].map(({ ticket }) => ({
    id: ticket.id,
    title: ticket.title.slice(0, 160),
    type: ticket.type,
    status: ticket.status,
  }));
}

export function readAgentEvidence(db, id) {
  return readTransaction(db, () => agentExecutionEvidence(db, ticketWithGuidance(db, id)));
}
