import { resolve } from "node:path";
import { z } from "zod";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { fail } from "../../../cli/errors.mjs";
import { requireAgentContext } from "../../../tickets/application/context/agent-assignment.mjs";
import { ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { executeTddCycle, executeTddRed } from "../../filesystem/tdd-execution.ts";
import { writeTransaction } from "../../persistence/transaction.ts";
import { PolicyDenial } from "../workflow/policy-denial.mjs";

const snapshotPaths = z.strictObject({ red: z.string(), green: z.string() });
const eventType = "ticket.tdd_executed";
const started = "ticket.tdd_started";

function binding(context) {
  return {
    execution_id: context.execution.id,
    assignment_id: context.assignmentId,
    context_fingerprint: context.fingerprint,
    commit: context.head,
  };
}

export function hasTicketTdd(ticket, context) {
  const expected = binding(context);
  const latest = ticket.events.findLast(
    ({ type, payload }) => [started, eventType].includes(type) && payload.execution_id === expected.execution_id,
  );
  return latest?.type === eventType && Object.entries(expected).every(([key, value]) => latest.payload[key] === value);
}

export function requireTicketTdd(ticket, context) {
  if (context?.tdd && !hasTicketTdd(ticket, context)) {
    throw new PolicyDenial(
      "tdd-required",
      "Verification requires native TDD evidence for the current approved assignment and Git candidate",
    );
  }
}

export function checkTicketTddPreflight(db, id, token) {
  const ticket = ticketWithGuidance(db, id);
  const context = requireAgentContext(db, ticket, { assignment_token: token }, "review");
  if (!context?.tdd || context.execution.stage !== "implementing") {
    fail("Native TDD execution requires an implementing ticket with TDD inputs in the approved plan");
  }
  if (!context.clean) throw new PolicyDenial("dirty-candidate", "TDD requires a clean Git candidate");
  return context;
}

export async function runTicketTdd(db, id, token, input, signal, phase) {
  const redOnly = phase === "red";
  const snapshots =
    redOnly && input === undefined
      ? undefined
      : (redOnly ? snapshotPaths.omit({ green: true }) : snapshotPaths).parse(input);
  const contextForCandidate = () => checkTicketTddPreflight(db, id, token);
  // A failed or interrupted replay must leave the candidate blocked. Only the
  // most recent invocation can publish evidence, even if two runners overlap.
  const { context, attempt } = writeTransaction(db, () => {
    const context = contextForCandidate();
    const attempt = appendTicketEvent(
      db,
      id,
      started,
      { ...binding(context), phase: redOnly ? "red" : "cycle" },
      "runtime",
    );
    return { context, attempt };
  });
  const expected = binding(context);
  const [executable, ...args] = JSON.parse(context.command);
  const { command: _plannedCommand, ...testInputs } = context.tdd;
  const plan = {
    ...(snapshots ?? { red: resolve(workspaceRoot, context.checkout) }),
    ...testInputs,
    baseCommit: context.baseCommit,
    executable,
    args,
  };
  const result = redOnly
    ? await executeTddRed(plan, signal, context.head)
    : await executeTddCycle(resolve(workspaceRoot, context.checkout), plan, signal);
  return writeTransaction(db, () => {
    const current = binding(contextForCandidate());
    const latest = ticketWithGuidance(db, id).events.findLast((e) => e.type === started);
    if (latest?.id !== attempt) fail("A more recent TDD execution superseded this run");
    if (
      Object.entries(expected).some(([key, value]) => current[key] !== value) ||
      (!redOnly && result.snapshots[2].commit !== current.commit)
    ) {
      fail("Approved assignment or Git candidate changed during native TDD execution");
    }
    const event_id = appendTicketEvent(
      db,
      id,
      redOnly ? "ticket.tdd_red" : eventType,
      {
        ...result,
        ...current,
        attempt,
        ...(redOnly && { review_binding: context.reviewBinding, branch: context.branch }),
      },
      "runtime",
    );
    return { event_id, ...result };
  });
}
