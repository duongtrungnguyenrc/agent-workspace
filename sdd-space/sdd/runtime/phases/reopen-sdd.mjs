import { z } from "zod";
import { fail } from "../../../cli/errors.mjs";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import {
  currentWorkflowArtifact,
  getWorkflowRun,
  invalidateSddReview,
  recordWorkflowReplan,
  recordWorkflowTrace,
} from "../../persistence/workflow-run-repository.ts";
import { writeTransaction } from "../../persistence/transaction.ts";

export const reopenSddInput = z.strictObject({
  run_id: z.uuid(),
  expected_revision: z.int().positive(),
  command_id: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(2000),
});

export function reopenSdd(db, raw) {
  const input = reopenSddInput.parse(raw);
  return writeTransaction(db, () => {
    const previous = db
      .prepare(
        `SELECT event_type, from_revision, receipt_json FROM workflow_run_transitions
       WHERE run_id = ? AND command_id = ?`,
      )
      .get(input.run_id, input.command_id);
    if (previous) {
      const receipt = JSON.parse(previous.receipt_json);
      if (
        previous.event_type !== "sdd_reopened" ||
        previous.from_revision !== input.expected_revision ||
        receipt.reason !== input.reason
      )
        fail("Conflicting workflow command ID");
      return receipt;
    }
    const run = getWorkflowRun(db, input.run_id);
    if (run?.phase !== "tdd" || !run.ticket_id) fail("Only a bound TDD run can reopen SDD");
    if (run.revision !== input.expected_revision) fail("Workflow run revision is stale");
    const ticket = db.prepare("SELECT status FROM tickets WHERE id = ?").get(run.ticket_id);
    if (ticket?.status !== "in_progress") fail("Only an in-progress ticket can reopen SDD");
    if (currentWorkflowArtifact(db, run)?.kind !== "spec_artifact") fail("The run is missing its bound specification");
    if (db.prepare("SELECT 1 FROM workflow_child_claims WHERE run_id = ? AND expires_at > ?").get(run.id, Date.now()))
      fail("Wait for active parallel workers to finish before reopening SDD");

    const receipt = recordWorkflowReplan(db, run, input.command_id, input.reason);
    const stamp = new Date().toISOString();
    db.prepare(
      `UPDATE tickets SET user_reviewed = 0, approved_revision_id = NULL, approved_knowledge_revision_id = NULL,
      local_review = 'pending', verification_event_id = NULL, review_verification_event_id = NULL, updated_at = ?
      WHERE id = ?`,
    ).run(stamp, run.ticket_id);
    invalidateSddReview(db, run.ticket_id);
    appendTicketEvent(db, run.ticket_id, "ticket.sdd_reopened", receipt, "runtime", stamp);
    recordWorkflowTrace(db, run.id, {
      phase_id: "tdd",
      hook_event: "onPhaseExit",
      tool_name: "workflow_run_reopen_sdd",
      ticket_id: run.ticket_id,
      outcome: "ok",
      payload: receipt,
    });
    recordWorkflowTrace(db, run.id, {
      phase_id: "sdd",
      hook_event: "onPhaseEnter",
      tool_name: "workflow_run_reopen_sdd",
      ticket_id: run.ticket_id,
      outcome: "ok",
      payload: receipt,
    });
    return receipt;
  });
}
