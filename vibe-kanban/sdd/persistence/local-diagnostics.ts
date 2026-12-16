import type { DatabaseSync } from "node:sqlite";

export function createLocalDiagnostics(db: DatabaseSync) {
  const inspect = db.prepare(`
    WITH active AS (
      SELECT run.id, run.state, step.available_at, step.lease_until,
        (SELECT bundle FROM sdd_workflow_context_sessions context
          WHERE context.run_id = run.id AND context.ordinal <= run.current_step
          ORDER BY context.ordinal DESC LIMIT 1) AS bundle
      FROM sdd_workflow_runs run
      JOIN sdd_workflow_steps step ON step.run_id = run.id AND step.ordinal = run.current_step
      WHERE run.project_id = $project AND run.state IN ('queued', 'running', 'waiting_human', 'held')
    )
    SELECT
      count(*) FILTER (WHERE state = 'queued') AS queued,
      count(*) FILTER (WHERE state = 'running') AS running,
      count(*) FILTER (WHERE state = 'waiting_human') AS waiting_human,
      count(*) FILTER (WHERE state = 'held') AS held,
      count(*) FILTER (WHERE state = 'running' AND lease_until <= $now) AS expired_leases,
      min(available_at) FILTER (WHERE state = 'queued' AND available_at <= $now) AS oldest_runnable_at,
      count(*) FILTER (WHERE json_array_length(bundle, '$.missing') > 0) AS missing_context,
      count(*) FILTER (WHERE json_array_length(bundle, '$.potentialConflicts') > 0) AS conflicted_context
    FROM active
  `);
  return (project: string) => {
    const observedAt = new Date().toISOString();
    const row = inspect.get({ $project: project, $now: observedAt });
    if (!row) throw new Error("Workspace diagnostic query returned no summary");
    return {
      observedAt,
      workflow: {
        queued: Number(row.queued),
        running: Number(row.running),
        waitingHuman: Number(row.waiting_human),
        held: Number(row.held),
        expiredLeases: Number(row.expired_leases),
        oldestRunnableAt:
          row.oldest_runnable_at === null
            ? null
            : String(row.oldest_runnable_at),
      },
      capturedContext: {
        missing: Number(row.missing_context),
        conflicted: Number(row.conflicted_context),
      },
    };
  };
}
