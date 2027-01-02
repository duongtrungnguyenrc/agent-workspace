import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { workflowRun, type WorkflowRun } from "../contracts/workflow-run.ts";

export function openWorkflowRun(db: DatabaseSync, workspaceConfigRevision: string): WorkflowRun {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO workflow_runs (id, workspace_config_revision, phase, gate_state, revision, workflow_version, created_at, updated_at)
     VALUES (?, ?, 'intake', NULL, 1, 1, datetime('now'), datetime('now'))`,
  ).run(id, workspaceConfigRevision);
  return getWorkflowRun(db, id)!;
}

export function getWorkflowRun(db: DatabaseSync, id: string): WorkflowRun | null {
  const row = db.prepare("SELECT * FROM workflow_runs WHERE id = ?").get(id);
  return row ? workflowRun.parse(row) : null;
}

export function activeTicketWorkflowRun(db: DatabaseSync, ticketId: number) {
  const row = db
    .prepare(
      `SELECT * FROM workflow_runs WHERE ticket_id = ? AND phase != 'completed'
    ORDER BY updated_at DESC, rowid DESC LIMIT 1`,
    )
    .get(ticketId);
  return row ? workflowRun.parse(row) : null;
}

export function executingFeatureTask(db: DatabaseSync, ticketId: number) {
  return db
    .prepare(
      `
    SELECT run.id, run.phase FROM workflow_runs run
    JOIN workflow_run_artifacts spec ON spec.id = (
      SELECT id FROM workflow_run_artifacts WHERE run_id = run.id AND kind = 'spec_artifact' ORDER BY rowid DESC LIMIT 1
    )
    WHERE run.phase IN ('tdd','deliver') AND json_type(spec.payload_json, '$.feature') = 'object'
      AND EXISTS (SELECT 1 FROM json_each(spec.payload_json, '$.plan_steps')
        WHERE json_extract(value, '$.ticket_id') = ?)
    LIMIT 1
  `,
    )
    .get(ticketId);
}

export function currentWorkflowGate(db: DatabaseSync, run: WorkflowRun) {
  if (!run.gate_state) return undefined;
  const gate = db
    .prepare(
      `SELECT id, gate_name AS name, state, target_ref FROM workflow_run_gates
    WHERE run_id = ? AND phase = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(run.id, run.phase);
  if (!gate) return undefined;
  const { id, ...state } = gate;
  return run.phase === "deliver" ? { id, ...state } : state;
}

function sessionKey(session: { harness: string; id: string }) {
  return createHash("sha256")
    .update(JSON.stringify([session.harness, session.id]))
    .digest("hex");
}

export function associateWorkflowSession(db: DatabaseSync, session: { harness: string; id: string }, runId: string) {
  db.prepare(
    `INSERT INTO workflow_run_sessions (session_key, run_id) VALUES (?, ?)
    ON CONFLICT(session_key) DO UPDATE SET run_id = excluded.run_id`,
  ).run(sessionKey(session), runId);
}

export function workflowRunForSession(db: DatabaseSync, session: { harness: string; id: string }) {
  const row = db.prepare("SELECT run_id FROM workflow_run_sessions WHERE session_key = ?").get(sessionKey(session));
  return row ? getWorkflowRun(db, String(row.run_id)) : null;
}

export function forgetWorkflowSession(db: DatabaseSync, session: { harness: string; id: string }) {
  db.prepare("DELETE FROM workflow_run_sessions WHERE session_key = ?").run(sessionKey(session));
}

export function invalidateSddReview(db: DatabaseSync, ticketId: number) {
  db.prepare(
    `UPDATE workflow_run_gates SET state = 'superseded'
    WHERE gate_name = 'sdd_review' AND state IN ('waiting', 'approved', 'rejected')
    AND run_id IN (SELECT id FROM workflow_runs WHERE ticket_id = ? AND phase = 'sdd')`,
  ).run(ticketId);
  db.prepare("UPDATE workflow_runs SET gate_state = NULL WHERE ticket_id = ? AND phase = 'sdd'").run(ticketId);
}

export function currentWorkflowArtifact(db: DatabaseSync, run: WorkflowRun) {
  const row = db
    .prepare("SELECT * FROM workflow_run_artifacts WHERE id = ? AND run_id = ?")
    .get(run.current_artifact_id, run.id);
  if (!row) return null;
  const raw = String(row.payload_json);
  if (createHash("sha256").update(raw).digest("hex") !== row.content_hash)
    throw new Error("Workflow artifact integrity check failed");
  return {
    id: row.id,
    kind: row.kind,
    schema_version: row.schema_version,
    content_hash: row.content_hash,
    source_refs: JSON.parse(String(row.source_refs_json)),
    payload: JSON.parse(raw),
  };
}

export function ticketWorkflowCheckout(db: DatabaseSync, ticketId: number) {
  const row = db
    .prepare(
      `SELECT a.payload_json FROM workflow_runs r
    JOIN workflow_run_artifacts a ON a.run_id = r.id AND a.kind = 'spec_artifact'
    WHERE r.ticket_id = ? AND r.phase IN ('tdd', 'deliver')
    ORDER BY r.updated_at DESC, a.rowid DESC LIMIT 1`,
    )
    .get(ticketId);
  if (!row) return null;
  const { worktree, knowledge_revision_id, plan_steps, subprojects, feature } = JSON.parse(String(row.payload_json));
  const write_scope = plan_steps?.flatMap((step: { write_scope?: string[] }) => step.write_scope ?? []) ?? [];
  return (
    worktree && {
      ...worktree,
      knowledge_revision_id,
      write_scope,
      ...(subprojects && { scoped_review: true }),
      ...(feature && { feature }),
    }
  );
}

export function appendWorkflowArtifact(
  db: DatabaseSync,
  runId: string,
  phase: string,
  kind: string,
  payload: Record<string, unknown>,
  sourceRefs: string[] = [],
) {
  const id = randomUUID();
  const payloadJson = JSON.stringify(payload);
  const contentHash = createHash("sha256").update(payloadJson).digest("hex");
  db.prepare(
    `INSERT INTO workflow_run_artifacts
      (id, run_id, phase, schema_version, kind, content_hash, payload_json, source_refs_json, created_at)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?, datetime('now'))`,
  ).run(id, runId, phase, kind, contentHash, payloadJson, JSON.stringify(sourceRefs));
  db.prepare("UPDATE workflow_runs SET current_artifact_id = ?, updated_at = datetime('now') WHERE id = ?").run(
    id,
    runId,
  );
  return id;
}

export function recordWorkflowTrace(db: DatabaseSync, runId: string, event: Record<string, unknown>) {
  db.prepare(
    `INSERT INTO workflow_run_traces
      (trace_id, run_id, phase_id, step_id, agent_id, parent_agent_id, hook_event, tool_name, ticket_id, gate_name, outcome, reason, token_usage_json, payload_json, duration_ms, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
  ).run(
    String(event.trace_id ?? randomUUID()),
    runId,
    String(event.phase_id ?? "unknown"),
    event.step_id == null ? null : String(event.step_id),
    String(event.agent_id ?? "runtime"),
    event.parent_agent_id == null ? null : String(event.parent_agent_id),
    String(event.hook_event ?? "unknown"),
    event.tool_name == null ? null : String(event.tool_name),
    event.ticket_id == null ? null : Number(event.ticket_id),
    event.gate_name == null ? null : String(event.gate_name),
    String(event.outcome ?? "ok"),
    event.reason == null ? null : String(event.reason),
    event.token_usage ? JSON.stringify(event.token_usage) : null,
    event.payload ? JSON.stringify(event.payload) : null,
    Number(event.duration_ms ?? 0),
  );
}

const nextPhase = new Map([
  ["intake", "sdd"],
  ["sdd", "tdd"],
  ["tdd", "deliver"],
  ["deliver", "completed"],
]);

export function transitionWorkflowRun(
  db: DatabaseSync,
  id: string,
  commandId: string,
  expectedRevision: number,
  artifactId: string | null = null,
) {
  const existing = db
    .prepare(
      "SELECT receipt_json, from_revision, artifact_id FROM workflow_run_transitions WHERE run_id = ? AND command_id = ?",
    )
    .get(id, commandId) as { receipt_json: string; from_revision: number; artifact_id: string | null } | undefined;
  if (existing) {
    if (existing.from_revision !== expectedRevision || existing.artifact_id !== artifactId)
      throw new Error("Conflicting workflow command ID");
    return JSON.parse(existing.receipt_json);
  }
  const run = getWorkflowRun(db, id);
  if (!run) throw new Error("Workflow run not found");
  if (run.revision !== expectedRevision) throw new Error("Workflow run revision is stale");
  if (!artifactId || run.current_artifact_id !== artifactId) throw new Error("Current phase artifact required");
  const artifact = db
    .prepare("SELECT phase FROM workflow_run_artifacts WHERE run_id = ? AND id = ?")
    .get(id, artifactId);
  if (artifact?.phase !== run.phase) throw new Error("Artifact belongs to a different phase");
  const toPhase = nextPhase.get(run.phase);
  if (!toPhase) throw new Error("Workflow run is already completed");
  const receipt = {
    run_id: id,
    command_id: commandId,
    from_phase: run.phase,
    to_phase: toPhase,
    revision: run.revision + 1,
  };
  const result = db
    .prepare(
      `UPDATE workflow_runs SET phase = ?, revision = ?, current_artifact_id = COALESCE(?, current_artifact_id), updated_at = datetime('now')
       WHERE id = ? AND revision = ?`,
    )
    .run(toPhase, run.revision + 1, artifactId, id, expectedRevision);
  if (result.changes !== 1) throw new Error("Workflow run changed concurrently");
  db.prepare(
    `INSERT INTO workflow_run_transitions (run_id, command_id, from_phase, to_phase, from_revision, to_revision, event_type, artifact_id, actor, receipt_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'phase_transition', ?, 'runtime', ?, datetime('now'))`,
  ).run(id, commandId, run.phase, toPhase, run.revision, run.revision + 1, artifactId, JSON.stringify(receipt));
  return receipt;
}

export function returnDeliveryToTdd(db: DatabaseSync, run: WorkflowRun, gateId: number) {
  const spec = db
    .prepare(
      `SELECT id FROM workflow_run_artifacts WHERE run_id = ? AND kind = 'spec_artifact'
    ORDER BY rowid DESC LIMIT 1`,
    )
    .get(run.id);
  if (run.phase !== "deliver" || !spec) throw new Error("Missing approved specification for rework");
  const revision = run.revision + 1;
  const command = `review-rejected:${gateId}`;
  const receipt = { run_id: run.id, command_id: command, from_phase: "deliver", to_phase: "tdd", revision };
  const changed = db
    .prepare(
      `UPDATE workflow_runs SET phase = 'tdd', revision = ?, gate_state = NULL, current_artifact_id = ?,
    updated_at = datetime('now') WHERE id = ? AND revision = ? AND phase = 'deliver'`,
    )
    .run(revision, spec.id, run.id, run.revision);
  if (changed.changes !== 1) throw new Error("Workflow run changed concurrently");
  db.prepare(
    `INSERT INTO workflow_run_transitions
    (run_id, command_id, from_phase, to_phase, from_revision, to_revision, event_type, artifact_id, actor, receipt_json, created_at)
    VALUES (?, ?, 'deliver', 'tdd', ?, ?, 'review_rejected', ?, 'user', ?, datetime('now'))`,
  ).run(run.id, command, run.revision, revision, spec.id, JSON.stringify(receipt));
  return receipt;
}

export function currentWorkflowReplan(db: DatabaseSync, run: WorkflowRun) {
  if (run.phase !== "sdd") return undefined;
  const row = db
    .prepare(
      `SELECT receipt_json FROM workflow_run_transitions
      WHERE run_id = ? AND to_revision = ? AND event_type = 'sdd_reopened'`,
    )
    .get(run.id, run.revision);
  return row ? JSON.parse(String(row.receipt_json)) : undefined;
}

export function recordWorkflowReplan(db: DatabaseSync, run: WorkflowRun, commandId: string, reason: string) {
  const receipt = {
    run_id: run.id,
    command_id: commandId,
    from_phase: "tdd",
    to_phase: "sdd",
    revision: run.revision + 1,
    reason,
  };
  const changed = db
    .prepare(
      `UPDATE workflow_runs SET phase = 'sdd', revision = ?, gate_state = NULL, updated_at = datetime('now')
    WHERE id = ? AND revision = ? AND phase = 'tdd'`,
    )
    .run(receipt.revision, run.id, run.revision);
  if (changed.changes !== 1) throw new Error("Workflow run changed concurrently");
  db.prepare(
    `INSERT INTO workflow_run_transitions
    (run_id, command_id, from_phase, to_phase, from_revision, to_revision, event_type, artifact_id, actor, receipt_json, created_at)
    VALUES (?, ?, 'tdd', 'sdd', ?, ?, 'sdd_reopened', ?, 'runtime', ?, datetime('now'))`,
  ).run(run.id, commandId, run.revision, receipt.revision, run.current_artifact_id, JSON.stringify(receipt));
  return receipt;
}
