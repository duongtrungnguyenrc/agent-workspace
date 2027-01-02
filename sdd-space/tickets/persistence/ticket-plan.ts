import type { DatabaseSync } from "node:sqlite";
import { parsePlanSteps, planStepInstructions } from "../application/ticket-plan.ts";

export function syncPlanSteps(db: DatabaseSync, ticketId: number, plan: unknown) {
  const parsed = parsePlanSteps(plan);
  const existing = db
    .prepare("SELECT position, title, status, detail FROM ticket_plan_steps WHERE ticket_id = ? ORDER BY position")
    .all(ticketId);
  db.prepare("DELETE FROM ticket_plan_steps WHERE ticket_id = ?").run(ticketId);
  const insert = db.prepare(
    "INSERT INTO ticket_plan_steps(ticket_id, position, title, status, detail, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const step of parsed) {
    const previous = existing.find((item) => item.title === step.title);
    insert.run(
      ticketId,
      step.position,
      step.title,
      previous?.status || step.status,
      previous?.detail || "",
      new Date().toISOString(),
    );
  }
}

export function backfillPlanSteps(db: DatabaseSync) {
  const tickets = db.prepare("SELECT id, execution_plan FROM tickets WHERE execution_plan <> ''").all();
  for (const ticket of tickets) {
    const count = Number(
      db.prepare("SELECT COUNT(*) AS count FROM ticket_plan_steps WHERE ticket_id = ?").get(ticket.id)?.count ?? 0,
    );
    if (!count && parsePlanSteps(ticket.execution_plan).length)
      syncPlanSteps(db, Number(ticket.id), ticket.execution_plan);
  }
}

export function replacePlanStepsAndRecalculateProgress(db: DatabaseSync, ticketId: number, plan: unknown) {
  syncPlanSteps(db, ticketId, plan);
  recalculatePlanProgress(db, ticketId);
}

function recalculatePlanProgress(db: DatabaseSync, ticketId: number) {
  const counts = db
    .prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed FROM ticket_plan_steps WHERE ticket_id = ?",
    )
    .get(ticketId);
  const total = Number(counts?.total ?? 0);
  if (total) {
    const completed = Number(counts?.completed ?? 0);
    db.prepare("UPDATE tickets SET progress_percent = ? WHERE id = ?").run(
      Math.round((completed / total) * 100),
      ticketId,
    );
  }
}

export function completeIntegratedStep(db: DatabaseSync, ticketId: number, position: number, commit: string) {
  db.prepare(
    "UPDATE ticket_plan_steps SET status = 'completed', detail = ?, updated_at = datetime('now') WHERE ticket_id = ? AND position = ?",
  ).run(`Verified and integrated ${commit}`, ticketId, position);
  recalculatePlanProgress(db, ticketId);
}

type ReplanStep = { step_id: string; depends_on: string[] };
export function reconcileReplannedSteps(
  db: DatabaseSync,
  ticket: {
    id: number;
    execution_plan: string;
    plan_steps: { id: number; title: string; position: number; status: string }[];
    events: { type: string; payload: { step?: string; step_status?: string } }[];
  },
  previous: { spec_revision_id: number; plan_revision_id: number; plan_steps: ReplanStep[] },
  specificationId: number,
  steps: ReplanStep[],
) {
  const revision = db
    .prepare("SELECT content FROM ticket_revisions WHERE ticket_id = ? AND id = ? AND kind = 'execution_plan'")
    .get(ticket.id, previous.plan_revision_id);
  const original = String(revision?.content ?? "");
  const nativeBlock = (plan: string) => plan.match(/^```sdd-tdd[ \t]*\r?\n[\s\S]*?^```[ \t]*\r?$/m)?.[0];
  const sameContract =
    previous.spec_revision_id === specificationId &&
    !!nativeBlock(original) &&
    nativeBlock(original) === nativeBlock(ticket.execution_plan);
  const oldSteps = parsePlanSteps(original);
  const positions = new Map(previous.plan_steps.map((step, index) => [step.step_id, index + 1]));
  const completion = new Map(
    ticket.events
      .filter((event) => event.type === "ticket.progress_logged")
      .map((event) => [event.payload.step, event.payload.step_status]),
  );
  const preserved = new Set<string>();
  for (const [index, step] of steps.entries()) {
    const current = ticket.plan_steps[index];
    const oldPosition = positions.get(step.step_id);
    if (!current || !oldPosition || !sameContract || current.status !== "completed") continue;
    const old = oldSteps[oldPosition - 1];
    if (
      old?.title === current.title &&
      completion.get(current.title) === "completed" &&
      planStepInstructions(original, oldPosition) === planStepInstructions(ticket.execution_plan, current.position)
    ) {
      preserved.add(step.step_id);
    }
  }
  // A completed step also depends on its prerequisites retaining their evidence.
  let changed = true;
  while (changed) {
    changed = false;
    for (const step of steps) {
      if (step.depends_on.some((dependency) => !preserved.has(dependency)))
        changed = preserved.delete(step.step_id) || changed;
    }
  }
  const reopen = db.prepare(
    "UPDATE ticket_plan_steps SET status = 'pending', detail = '', updated_at = datetime('now') WHERE id = ?",
  );
  for (const [index, step] of steps.entries()) {
    const current = ticket.plan_steps[index];
    if (current && !preserved.has(step.step_id)) reopen.run(current.id);
  }
  recalculatePlanProgress(db, ticket.id);
}
