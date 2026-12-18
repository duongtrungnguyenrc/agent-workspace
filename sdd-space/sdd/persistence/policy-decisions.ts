import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { policyAuditEntry, type managedPolicyDecision } from "../contracts/policy.ts";
import type { revisionRef } from "../contracts/v0.ts";
import type { workflowRunView } from "../contracts/workflow-runtime.ts";

type Run = z.output<typeof workflowRunView>;
type Decision = z.output<typeof managedPolicyDecision>;
type Ref = z.output<typeof revisionRef>;

export const policyDecisionsSchema = `
  CREATE TABLE sdd_policy_decisions (
    sequence INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES sdd_projects(id),
    run_id TEXT NOT NULL REFERENCES sdd_workflow_runs(id),
    ordinal INTEGER NOT NULL,
    actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
    occurred_at TEXT NOT NULL,
    document TEXT NOT NULL,
    FOREIGN KEY (run_id, ordinal) REFERENCES sdd_workflow_steps(run_id, ordinal)
  ) STRICT;
  CREATE INDEX sdd_policy_decisions_run ON sdd_policy_decisions(project_id, run_id, sequence);
`;

export function createPolicyDecisions(db: DatabaseSync) {
  const insert = db.prepare(`
    INSERT INTO sdd_policy_decisions (project_id, run_id, ordinal, actor_id, occurred_at, document)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const list = db.prepare(`
    SELECT sequence, ordinal, actor_id, occurred_at, document
    FROM sdd_policy_decisions WHERE project_id = ? AND run_id = ? AND sequence > ?
    ORDER BY sequence LIMIT 101
  `);
  function record(
    run: Run,
    actorId: string,
    operation: Pick<z.output<typeof policyAuditEntry>, "phase" | "resource">,
    decision: Decision,
    recordedAt: string,
    pins?: { bundle: Ref; executable: Ref },
    changedPathsHash?: string,
  ) {
    insert.run(
      run.projectId,
      run.id,
      run.ordinal,
      actorId,
      recordedAt,
      JSON.stringify({
        ...decision,
        ...operation,
        step: run.step,
        workflow: run.workflow,
        version: run.version,
        workItem: run.workItem,
        configuration: run.configuration,
        policy: run.policy,
        ...(pins && { context: pins.bundle, approval: pins.executable }),
        ...(changedPathsHash && { changedPathsHash }),
      }),
    );
  }
  return {
    record,
    list(projectId: string, runId: string, after: number) {
      const rows = list.all(projectId, runId, after);
      const decisions = rows.slice(0, 100).map((row) =>
        policyAuditEntry.parse({
          ...JSON.parse(String(row.document)),
          sequence: row.sequence,
          ordinal: row.ordinal,
          actorId: row.actor_id,
          occurredAt: row.occurred_at,
        }),
      );
      return {
        decisions,
        nextAfter: rows.length > decisions.length ? (decisions.at(-1)?.sequence ?? null) : null,
      };
    },
  };
}
