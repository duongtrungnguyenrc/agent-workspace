import type { DatabaseSync } from "node:sqlite";
import type { WorkflowNotificationKey } from "../contracts/workflow-notifications.ts";

export const workflowNotificationSchema = `
  CREATE TABLE sdd_workflow_notification_receipts (
    actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
    run_id TEXT NOT NULL REFERENCES sdd_workflow_runs(id),
    event_sequence INTEGER NOT NULL REFERENCES sdd_workflow_events(sequence),
    kind TEXT NOT NULL CHECK (kind IN ('approval', 'approval_expired', 'held', 'failed')),
    acknowledged_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, run_id, event_sequence, kind)
  ) STRICT;
`;

export function createWorkflowNotificationStore(db: DatabaseSync) {
  // A gate's initial event remains stable across feedback and other non-transition
  // events. Held/failed runs refer to the event that put the run in that state.
  const eligible = db.prepare(`
    SELECT r.id, e.sequence, e.occurred_at
    FROM sdd_workflow_runs r
    JOIN sdd_workflow_events e ON e.sequence = (
      SELECT CASE WHEN r.state = 'waiting_human' THEN min(sequence) ELSE max(sequence) END
      FROM sdd_workflow_events
      WHERE run_id = r.id AND ordinal = r.current_step
    )
    WHERE r.project_id = $project
      AND ($run IS NULL OR r.id = $run)
      AND (
        (r.state = 'waiting_human' AND ($canApprove OR $canManage OR r.actor_id = $actor))
        OR (r.state IN ('held', 'failed') AND ($canManage OR r.actor_id = $actor))
      )
    ORDER BY e.sequence DESC
  `);
  const receipt = db.prepare(`
    SELECT acknowledged_at FROM sdd_workflow_notification_receipts
    WHERE actor_id = ? AND run_id = ? AND event_sequence = ? AND kind = ?
  `);
  const acknowledge = db.prepare(`
    INSERT INTO sdd_workflow_notification_receipts
      (actor_id, run_id, event_sequence, kind, acknowledged_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (actor_id, run_id, event_sequence, kind) DO NOTHING
  `);
  function acknowledgedAt(actorId: string, key: WorkflowNotificationKey) {
    return receipt.get(actorId, key.runId, key.eventSequence, key.kind)?.acknowledged_at as string | undefined;
  }
  return {
    eligible(projectId: string, actorId: string, canApprove: boolean, canManage: boolean, runId?: string) {
      return eligible
        .all({
          $project: projectId,
          $actor: actorId,
          $canApprove: Number(canApprove),
          $canManage: Number(canManage),
          $run: runId ?? null,
        })
        .map((row) => ({
          runId: String(row.id),
          eventSequence: Number(row.sequence),
          occurredAt: String(row.occurred_at),
        }));
    },
    acknowledgedAt,
    acknowledge(actorId: string, key: WorkflowNotificationKey, now: string) {
      acknowledge.run(actorId, key.runId, key.eventSequence, key.kind, now);
      return acknowledgedAt(actorId, key)!;
    },
  };
}
