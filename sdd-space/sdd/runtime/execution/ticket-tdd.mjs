import { resolve } from "node:path";
import { z } from "zod";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { fail } from "../../../cli/errors.mjs";
import { requireAgentContext } from "../../../tickets/application/context/agent-assignment.mjs";
import { cleanCandidate } from "../../../tickets/application/ticket-candidate.mjs";
import { ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { executeTddCycle } from "../../filesystem/tdd-execution.ts";
import { writeTransaction } from "../../persistence/transaction.ts";
import { PolicyDenial } from "../workflow/policy-denial.mjs";

const snapshotPaths = z.strictObject({ red: z.string(), green: z.string() });
const eventType = "ticket.tdd_executed";

function binding(context) {
  return {
    execution_id: context.execution.id,
    assignment_id: context.assignmentId,
    context_fingerprint: context.fingerprint,
    commit: context.head,
  };
}

export function requireTicketTdd(ticket, context) {
  if (!context?.policy.tdd) return;
  const expected = binding(context);
  if (
    !ticket.events.some(
      ({ type, payload }) =>
        type === eventType && Object.entries(expected).every(([key, value]) => payload[key] === value),
    )
  ) {
    throw new PolicyDenial(
      "tdd-required",
      "Verification requires native TDD evidence for the current approved assignment and Git candidate",
    );
  }
}

export function checkTicketTddPreflight(db, id, token) {
  const ticket = ticketWithGuidance(db, id);
  const context = requireAgentContext(db, ticket, { assignment_token: token }, "review");
  if (!context?.policy.tdd || context.execution.stage !== "implementing") {
    fail("Native TDD execution requires an implementing ticket with a pinned TDD policy");
  }
  if (cleanCandidate(resolve(workspaceRoot, context.checkout)) !== context.head) fail("Git candidate changed");
  return context;
}

export async function runTicketTdd(db, id, token, input, signal) {
  const snapshots = snapshotPaths.parse(input);
  const contextForCandidate = () => checkTicketTddPreflight(db, id, token);
  const context = contextForCandidate();
  const expected = binding(context);
  const [executable, ...args] = JSON.parse(context.command);
  const result = await executeTddCycle(
    resolve(workspaceRoot, context.checkout),
    {
      ...snapshots,
      ...context.policy.tdd,
      baseCommit: context.baseCommit,
      executable,
      args,
    },
    signal,
  );
  return writeTransaction(db, () => {
    const current = binding(contextForCandidate());
    if (
      Object.entries(expected).some(([key, value]) => current[key] !== value) ||
      result.snapshots[2].commit !== current.commit
    ) {
      fail("Approved assignment or Git candidate changed during native TDD execution");
    }
    const event_id = appendTicketEvent(db, id, eventType, { ...result, ...current }, "runtime");
    return { event_id, ...result };
  });
}
