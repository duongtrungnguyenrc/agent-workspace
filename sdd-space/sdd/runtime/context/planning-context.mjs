import { hashJson } from "../../application/content-hash.ts";
import { writeTransaction } from "../../persistence/transaction.ts";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { ticketAgentContext } from "../../../tickets/application/context/agent-context.mjs";
import { ticketBrief, ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";
import { PolicyDenial } from "../workflow/policy-denial.mjs";

const enrolled = "ticket.runtime_work_enrolled";
const delivered = "ticket.planning_context_delivered";

export function isRuntimeWork(ticket) {
  return ticket.events.some(({ type }) => type === enrolled);
}

export function activePlanStep(ticket) {
  return ticket.plan_steps.find(({ status }) => status !== "completed") ?? null;
}

export function enrollRuntimeWork(db, ticket) {
  if (ticket.type === "task" && !isRuntimeWork(ticket)) {
    appendTicketEvent(db, ticket.id, enrolled, {}, "runtime");
  }
}

function assemble(db, id, { query, path, checkout }) {
  return {
    ...ticketAgentContext(db, id, { query, path, checkout, role: "implementation" }),
    brief: ticketBrief(db, id, { max_bytes: 8192 }),
  };
}

export function deliverPlanningContext(db, id, options) {
  return writeTransaction(db, () => {
    const ticket = ticketWithGuidance(db, id);
    const context = assemble(db, id, options);
    if (!ticket.user_reviewed && process.env.SDD_AGENT_WORKFLOW === "work") enrollRuntimeWork(db, ticket);
    const event_id = appendTicketEvent(db, ticket.id, delivered, {
      checkout: context.code.checkout,
      path: context.code.path,
      query: options.query,
      head: context.code.head,
      digest: hashJson(context),
    }, "runtime");
    return { ...context, event_id };
  });
}

export function requirePlanningContext(db, ticket) {
  if (!isRuntimeWork(ticket)) return;
  const evidence = ticket.events.findLast(({ type }) => type === delivered)?.payload;
  if (!evidence || evidence.knowledge_revision_id !== ticket.knowledge_revisions[0]?.revision_id ||
      evidence.digest !== hashJson(assemble(db, ticket.id, evidence))) {
    throw new PolicyDenial("planning-context-required", "Load current graph and tracked-source planning context for this ticket before changing or approving its plan");
  }
}
