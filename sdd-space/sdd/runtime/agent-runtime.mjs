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

const intakeCandidateLimit = 5;

export { assignTicketAgent, ticketAgentHook, ticketAssignmentKnowledge, ticketAssignmentSkill, ticketAssignmentSource };
export { recordAgentNativeEvent } from "../../tickets/application/context/agent-assignment.mjs";
export {
  moveAgentTicket,
  moveTicket,
  start as startImplementation,
} from "../../tickets/application/ticket-service.mjs";
export { assignmentContextCategories } from "./context/assignment-context.mjs";

export function agentAssignmentEnvironment(env) {
  const ticket = env.SDD_AGENT_TICKET_ID;
  const token = env.SDD_ASSIGNMENT_TOKEN;
  if (ticket === undefined && token === undefined) return null;
  if (
    !/^[1-9]\d*$/.test(ticket ?? "") ||
    !Number.isSafeInteger(Number(ticket)) ||
    !/^[A-Za-z0-9_-]{43}$/.test(token ?? "")
  ) {
    fail("Managed agent integration requires a valid SDD_AGENT_TICKET_ID and SDD_ASSIGNMENT_TOKEN");
  }
  return { id: Number(ticket), token };
}

export function loadAgentContext(db, id, options) {
  if (options.assignment_token) return ticketAgentHook(db, id, { ...options, event: "step-resume" });
  if (options.categories !== undefined) fail("Context categories require an agent assignment token");
  if (options.role === "planning") return deliverPlanningContext(db, id, options);
  return ticketAgentContext(db, id, options);
}

export function graphPromptContext(db, prompt) {
  if (typeof prompt !== "string" || !prompt.trim()) fail("Work prompt is required for graph intake");
  const ids = [...new Set([...prompt.matchAll(/\bSDD-([1-9]\d*)\b/gi)].map((match) => Number(match[1])))];
  if (ids.some((id) => !Number.isSafeInteger(id))) fail("Invalid SDD ticket ID in work prompt");
  return writeTransaction(db, () => {
    if (ids.length === 1) {
      const ticket = findTicket(db, ids[0]);
      if (ticket && ["task", "feature", "group"].includes(ticket.type)) {
        if (!ticket.user_reviewed && ticket.status === "open") enrollRuntimeWork(db, ticket);
        const task = ticket.type === "task";
        const scope = confirmedScope(db, ticket);
        return {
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
    const candidates = ids.length === 0 ? intakeCandidates(db, prompt) : [];
    if (ids.length > 1) {
      for (const id of ids.slice(0, intakeCandidateLimit)) candidates.push({ id });
    }
    const intake_id = randomUUID();
    const context = {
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
        ? "Ask the user to confirm scope in a separate local terminal using sdd agent-intake confirm."
        : "No matching ticket was found. Ask the user for scope before creating a task.",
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
  return { intake_id: intake.id, ...confirmedScope(db, ticket) };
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
    const candidate = JSON.parse(intake.pending_context).candidates.find(({ id }) => id === ticketId);
    if (!candidate) fail("Select a candidate from this managed intake");
    const ticket = ticketWithGuidance(db, ticketId);
    if (!["group", "feature", "task"].includes(ticket.type) || (candidate.type && candidate.type !== ticket.type)) {
      fail("Candidate is no longer an eligible scope; start intake again");
    }
    confirmRuntimeIntake(db, id, ticket);
    if (!ticket.user_reviewed && ticket.status === "open") enrollRuntimeWork(db, ticket);
    return intakeContext(db, loadIntakeRecord(db, id));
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
