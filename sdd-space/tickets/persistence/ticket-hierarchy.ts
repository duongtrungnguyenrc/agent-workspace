import type { DatabaseSync } from "node:sqlite";
import { persistTicketTransition } from "./ticket-history.ts";

type CloseGate = (db: DatabaseSync, ticketId: number) => boolean;

export function reconcileTicketHierarchy(
  db: DatabaseSync,
  startIds: readonly (number | null | undefined)[],
  canClose: CloseGate,
  stamp: string,
) {
  const read = db.prepare("SELECT id, parent_id, type, status, auto_closed_from FROM tickets WHERE id = ?");
  const managed = db.prepare(
    "SELECT 1 FROM ticket_events WHERE ticket_id = ? AND type = 'ticket.feature_workflow_bound' AND actor = 'runtime' LIMIT 1",
  );
  const reviewing = db.prepare(`
    SELECT 1 FROM workflow_runs run JOIN tickets coordinator ON coordinator.id = run.ticket_id
    JOIN workflow_run_artifacts report ON report.id = run.current_artifact_id AND report.kind = 'tdd_report'
    WHERE coordinator.parent_id = ? AND run.phase = 'deliver'
      AND json_extract(report.payload_json, '$.feature.ticket_id') = coordinator.parent_id LIMIT 1
  `);
  const implementation = db.prepare(`
    SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE status = 'closed') AS closed,
      COUNT(*) FILTER (WHERE status != 'closed') AS outstanding,
      COUNT(*) FILTER (WHERE status IN ('in_progress', 'ready_to_deliver', 'in_review', 'closed')) AS started,
      COUNT(*) FILTER (WHERE status = 'in_review') AS reviewing,
      COUNT(*) FILTER (WHERE status = 'hold') AS held,
      ROUND(AVG(CASE WHEN status = 'closed' THEN 100 WHEN progress_percent IS NOT NULL THEN progress_percent
        WHEN status = 'in_review' THEN 75 WHEN status = 'ready_to_deliver' THEN 90
        WHEN status = 'in_progress' THEN 50 WHEN user_reviewed THEN 25 ELSE 0 END)) AS percent
    FROM tickets WHERE parent_id = ? AND type = 'task' AND status != 'cancelled'
  `);
  const descendants = db.prepare(`
    WITH RECURSIVE branch(id) AS (
      SELECT id FROM tickets WHERE parent_id = ? AND id != ?
      UNION
      SELECT child.id FROM tickets child JOIN branch parent ON child.parent_id = parent.id WHERE child.id != ?
    )
    SELECT
      COUNT(*) FILTER (WHERE leaf) AS total,
      COUNT(*) FILTER (WHERE leaf AND status = 'closed') AS closed,
      COUNT(*) FILTER (WHERE status != 'closed') AS outstanding,
      ROUND(AVG(CASE WHEN leaf THEN CASE
        WHEN status = 'closed' THEN 100
        WHEN progress_percent IS NOT NULL THEN progress_percent
        WHEN status = 'cancelled' THEN 0
        WHEN status = 'in_review' THEN 75
        WHEN status = 'ready_to_deliver' THEN 90
        WHEN status = 'in_progress' THEN 50
        WHEN status = 'hold' THEN 30
        WHEN user_reviewed THEN 25 ELSE 10 END END)) AS percent
    FROM (
      SELECT ticket.*,
        NOT EXISTS (SELECT 1 FROM tickets child WHERE child.parent_id = ticket.id) AS leaf
      FROM tickets ticket JOIN branch ON branch.id = ticket.id
    )
  `);
  const update = db.prepare(`
    UPDATE tickets SET descendant_total = ?, descendant_closed = ?, descendant_progress_percent = ?, updated_at = ?
    WHERE id = ? AND (descendant_total != ? OR descendant_closed != ? OR descendant_progress_percent IS NOT ?)
  `);
  const mark = db.prepare("UPDATE tickets SET auto_closed_from = ? WHERE id = ?");

  for (const startId of new Set(startIds)) {
    const visited = new Set<number>();
    let id = startId;
    while (id != null && !visited.has(id)) {
      visited.add(id);
      const ticket = read.get(id);
      if (!ticket) break;
      const status = ticket.type === "feature" && managed.get(id) ? implementation.get(id) : undefined;
      const { total, closed, outstanding, percent } = status ?? descendants.get(id, id, id)!;
      update.run(total, closed, percent, stamp, id, total, closed, percent);

      const childrenClosed = Number(total) > 0 && Number(outstanding) === 0;
      if (childrenClosed && ticket.status !== "closed" && ticket.status !== "cancelled" && canClose(db, id)) {
        persistTicketTransition(db, id, "closed", "ticket.auto_closed", { from: ticket.status, to: "closed" }, stamp);
        mark.run(ticket.status, id);
      } else if (!childrenClosed && ticket.status === "closed" && typeof ticket.auto_closed_from === "string") {
        const previous = ticket.auto_closed_from;
        persistTicketTransition(db, id, previous, "ticket.auto_reopened", { from: "closed", to: previous }, stamp);
        mark.run(null, id);
      } else if (status && ticket.status !== "closed" && ticket.status !== "cancelled" && Number(total) > 0) {
        const next = Number(status.held)
          ? "hold"
          : Number(status.reviewing) || reviewing.get(id)
            ? "in_review"
            : Number(status.started)
              ? "in_progress"
              : "open";
        if (next !== ticket.status)
          persistTicketTransition(
            db,
            id,
            next,
            "ticket.feature_status_changed",
            { from: ticket.status, to: next },
            stamp,
          );
      }
      id = ticket.parent_id as number | null;
    }
  }
}
