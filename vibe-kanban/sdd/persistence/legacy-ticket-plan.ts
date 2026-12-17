import type { DatabaseSync } from "node:sqlite";
import { parsePlanSteps } from "../application/legacy-ticket-plan.ts";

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
