import { fail } from "../../cli/errors.mjs";
import {
  assignTicketAgent,
  ticketAgentHook,
  ticketAssignmentKnowledge,
  ticketAssignmentSkill,
  ticketAssignmentSource,
} from "../../tickets/application/context/agent-assignment.mjs";
import { ticketAgentContext } from "../../tickets/application/context/agent-context.mjs";
import { smartSearch, ticketBrief, ticketWithGuidance } from "../../tickets/application/ticket-service.mjs";
import { LiteralCommandValue } from "../../workspace/command-values.mjs";
import { readTransaction, writeTransaction } from "../persistence/transaction.ts";
import { deliverPlanningContext, enrollRuntimeWork } from "./context/planning-context.mjs";
import { agentExecutionEvidence } from "./execution/agent-execution.mjs";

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
      const ticket = ticketWithGuidance(db, ids[0]);
      if (!ticket.user_reviewed && ticket.status === "open") enrollRuntimeWork(db, ticket);
      return {
        ticket_id: ids[0],
        context: ticketBrief(db, ids[0], { max_bytes: 8192 }),
        next_action: "Call ticket_planning_context with a tracked source or test path before drafting the spec. Reload planning context after updating the plan, then request human approval. Implementation requires an approved assignment.",
      };
    }
    const candidates = ids.length
      ? ids.map((id) => ({ id }))
      : smartSearch(db, { query: new LiteralCommandValue(prompt.trim().slice(0, 1000)), limit: 5 })
          .results.map(({ ticket }) => ({ id: ticket.id, title: ticket.title.slice(0, 160), type: ticket.type, status: ticket.status }));
    return {
      candidates,
      next_action: candidates.length
        ? "Confirm the relevant ticket if ambiguous, then load ticket_planning_context before drafting the spec."
        : "No matching ticket was found. Create a draft task, then load ticket_planning_context before drafting its specification and plan.",
    };
  });
}

export function readAgentEvidence(db, id) {
  return readTransaction(db, () => agentExecutionEvidence(db, ticketWithGuidance(db, id)));
}
