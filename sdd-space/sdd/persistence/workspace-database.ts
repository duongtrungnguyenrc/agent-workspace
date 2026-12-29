import { initializeRuntimeLogs } from "./runtime-logs.ts";
import { backfillApprovedTicketQueue } from "../../tickets/persistence/ticket-approval.ts";
import { reconcileTicketHierarchy } from "../../tickets/persistence/ticket-hierarchy.ts";
import { persistTicketTransition } from "../../tickets/persistence/ticket-history.ts";
import { initializeTicketKnowledge } from "../../tickets/persistence/ticket-knowledge.ts";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backfillPlanSteps } from "../../tickets/persistence/ticket-plan.ts";
import { backfillTicketVersions } from "../../tickets/persistence/ticket-versions.ts";
import { writeTransaction } from "./transaction.ts";

export function openWorkspaceDatabase(
  path: string,
  canAutoClose: Parameters<typeof reconcileTicketHierarchy>[2] = () => false,
) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // The local server keeps a long-lived connection while agents run CLI commands against the same file.
  // WAL lets readers and one writer overlap, and busy_timeout makes both sides wait instead of failing with "database is locked".
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA foreign_keys = ON");
    writeTransaction(db, () => {
      migrateWorkspaceSecurity(db);
      const backfillHierarchy = initializeSchema(db);
      const stamp = new Date().toISOString();
      backfillApprovedTicketQueue(db, stamp);
      const parentIds = migrateReviewStatus(db, stamp);
      if (backfillHierarchy) {
        parentIds.push(
          ...db
            .prepare(
              `
          SELECT DISTINCT parent_id FROM tickets ticket
          WHERE parent_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM tickets child WHERE child.parent_id = ticket.id)
        `,
            )
            .all()
            .map(({ parent_id }) => Number(parent_id)),
        );
      }
      reconcileTicketHierarchy(db, parentIds, canAutoClose, stamp);
    });
    return db;
  } catch (error) {
    // Closing the connection rolls back any unfinished startup migration.
    db.close();
    throw error;
  }
}

function migrateReviewStatus(db: DatabaseSync, stamp: string) {
  const key = "ticket_review_status_migrated";
  if (db.prepare("SELECT 1 FROM workspace_settings WHERE key = ?").get(key)) return [];

  const reviews = db
    .prepare(
      `
    SELECT t.id, t.status, t.parent_id, t.local_review, v.id AS verification_event_id
    FROM tickets t
    JOIN ticket_events v ON v.id = t.verification_event_id AND v.ticket_id = t.id
    JOIN ticket_events r ON r.id = (
      SELECT MAX(id) FROM ticket_events WHERE ticket_id = t.id AND type GLOB 'ticket.local_review_*'
    )
    WHERE t.type = 'task' AND t.status IN ('in_progress', 'in_review')
      AND t.candidate_gate_required = 1 AND t.user_reviewed = 1
      AND t.review_verification_event_id = v.id AND v.type = 'ticket.verification_recorded'
      AND r.id > v.id
      AND (
        (t.local_review = 'confirmed' AND r.type = 'ticket.local_review_confirmed' AND r.actor = 'user')
        OR (t.status = 'in_progress' AND t.local_review = 'requested' AND r.type = 'ticket.local_review_requested')
      )
      AND json_extract(r.payload, '$.verification_event_id') = v.id
      AND json_extract(v.payload, '$.passed') = 1
      AND json_extract(v.payload, '$.approval_event_id') = (
        SELECT MAX(id) FROM ticket_events WHERE ticket_id = t.id AND type = 'ticket.approved'
      )
      AND t.approved_knowledge_revision_id = (
        SELECT id FROM ticket_knowledge_revisions WHERE ticket_id = t.id ORDER BY revision DESC LIMIT 1
      )
      AND json_extract(v.payload, '$.knowledge_revision_id') = t.approved_knowledge_revision_id
      AND json_extract(r.payload, '$.knowledge_revision_id') = t.approved_knowledge_revision_id
      AND json_extract(v.payload, '$.commit') = json_extract(r.payload, '$.commit')
  `,
    )
    .all();
  for (const row of reviews) {
    const status = row.local_review === "confirmed" ? "ready_to_deliver" : "in_review";
    persistTicketTransition(
      db,
      Number(row.id),
      status,
      "ticket.review_status_migrated",
      {
        from: row.status,
        to: status,
        verification_event_id: row.verification_event_id,
      },
      stamp,
    );
  }
  db.prepare("INSERT INTO workspace_settings (key, value, updated_at) VALUES (?, ?, ?)").run(key, "1", stamp);
  return reviews.flatMap(({ parent_id }) => (parent_id == null ? [] : [Number(parent_id)]));
}

// Preserve security settings, audit records and encrypted connector credentials from existing installations.
// Historical model execution tables remain inert and are never created for a new workspace.
function migrateWorkspaceSecurity(db: DatabaseSync) {
  const exists = (name: string) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
  for (const suffix of ["credentials", "auth_sessions", "audit_events"]) {
    const previous = `gateway_${suffix}`;
    const current = `workspace_${suffix}`;
    if (exists(previous) && !exists(current)) db.exec(`ALTER TABLE ${previous} RENAME TO ${current}`);
  }
  if (exists("workspace_settings")) {
    for (const suffix of ["password_hash", "lan_enabled", "bind_host", "session_ttl_hours", "allowed_origins"]) {
      db.prepare(
        `UPDATE workspace_settings SET key = ? WHERE key = ? AND NOT EXISTS (SELECT 1 FROM workspace_settings WHERE key = ?)`,
      ).run(`workspace_${suffix}`, `gateway_${suffix}`, `workspace_${suffix}`);
    }
  }
}

function initializeSchema(db: DatabaseSync) {
  initializeRuntimeLogs(db);
  ensureColumn(db, "runtime_logs", "output", "TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'group',
      status TEXT NOT NULL DEFAULT 'open',
      user_reviewed INTEGER NOT NULL DEFAULT 0,
      progress_percent INTEGER,
      approved_revision_id INTEGER,
      raw_requirement TEXT NOT NULL DEFAULT '',
      specification TEXT NOT NULL DEFAULT '',
      execution_plan TEXT NOT NULL DEFAULT '',
      source_type TEXT,
      source_id TEXT,
      source_url TEXT,
      source_snapshot TEXT NOT NULL DEFAULT '',
      source_evidence TEXT NOT NULL DEFAULT '[]',
      user_comments TEXT NOT NULL DEFAULT '',
      open_questions TEXT NOT NULL DEFAULT '',
      local_review TEXT NOT NULL DEFAULT 'pending',
      local_review_note TEXT NOT NULL DEFAULT '',
      branch TEXT,
      base_commit TEXT,
      head_commit TEXT,
      pr_url TEXT,
      pr_number TEXT,
      pr_status TEXT,
      pipeline_status TEXT,
      pipeline_url TEXT,
      action_items TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_agent_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('implementation', 'review')),
      approval_event_id INTEGER NOT NULL,
      revision_id INTEGER NOT NULL,
      checkout TEXT NOT NULL,
      path TEXT NOT NULL,
      query TEXT NOT NULL,
      base_commit TEXT NOT NULL,
      context_fingerprint TEXT,
      verifier_command TEXT,
      scope_paths TEXT NOT NULL,
      UNIQUE(ticket_id, role)
    );

    CREATE TABLE IF NOT EXISTS runtime_auto_assignments (
      assignment_id INTEGER PRIMARY KEY REFERENCES ticket_agent_assignments(id) ON DELETE CASCADE,
      binding TEXT NOT NULL, owner TEXT NOT NULL, branch TEXT NOT NULL,
      operation TEXT, expires INTEGER
    );
    CREATE TABLE IF NOT EXISTS runtime_continuations (
      owner TEXT PRIMARY KEY, scope INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL, expires INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0,
      question TEXT, reply_id TEXT
    );

    CREATE TABLE IF NOT EXISTS runtime_intakes (
      id TEXT PRIMARY KEY,
      pending_context TEXT NOT NULL,
      confirmed_ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
      confirmed_type TEXT,
      CHECK ((confirmed_ticket_id IS NULL) = (confirmed_type IS NULL))
    );

    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      workspace_config_revision TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('intake', 'sdd', 'tdd', 'deliver', 'completed')),
      gate_state TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      ticket_id INTEGER REFERENCES tickets(id),
      workflow_version INTEGER NOT NULL,
      current_artifact_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_run_sessions (
      session_key TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS workflow_run_artifacts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      phase TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('intake_summary', 'spec_artifact', 'tdd_report', 'delivery_report')),
      content_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      source_refs_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_run_transitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      command_id TEXT NOT NULL,
      from_phase TEXT,
      to_phase TEXT NOT NULL,
      from_revision INTEGER NOT NULL,
      to_revision INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      artifact_id TEXT,
      actor TEXT NOT NULL,
      receipt_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(run_id, command_id)
    );
    CREATE TABLE IF NOT EXISTS workflow_run_gates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      phase TEXT NOT NULL,
      gate_name TEXT NOT NULL,
      state TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_child_claims (
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      step_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY (run_id, step_id)
    );
    CREATE TABLE IF NOT EXISTS workflow_run_traces (
      cursor INTEGER PRIMARY KEY AUTOINCREMENT,
      trace_id TEXT NOT NULL,
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      phase_id TEXT NOT NULL,
      step_id TEXT,
      agent_id TEXT NOT NULL,
      parent_agent_id TEXT,
      hook_event TEXT NOT NULL,
      tool_name TEXT,
      ticket_id INTEGER,
      gate_name TEXT,
      outcome TEXT NOT NULL,
      reason TEXT,
      token_usage_json TEXT,
      payload_json TEXT,
      duration_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_executions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      approval_event_id INTEGER NOT NULL,
      revision_id INTEGER NOT NULL,
      stage TEXT NOT NULL CHECK (stage IN ('ready', 'implementing', 'verified', 'awaiting-review', 'reviewed')),
      verification_event_id INTEGER,
      UNIQUE(ticket_id, approval_event_id)
    );

    CREATE TABLE IF NOT EXISTS ticket_execution_transitions (
      id INTEGER PRIMARY KEY,
      execution_id INTEGER NOT NULL REFERENCES ticket_executions(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      from_stage TEXT,
      to_stage TEXT NOT NULL,
      verification_event_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS ticket_execution_transitions_execution_idx
      ON ticket_execution_transitions(execution_id, id);

    CREATE TABLE IF NOT EXISTS ticket_execution_policy_violations (
      id INTEGER PRIMARY KEY,
      execution_id INTEGER NOT NULL REFERENCES ticket_executions(id) ON DELETE CASCADE,
      assignment_id INTEGER NOT NULL REFERENCES ticket_agent_assignments(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      stage TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS ticket_execution_policy_violations_execution_idx
      ON ticket_execution_policy_violations(execution_id, id);

    CREATE TABLE IF NOT EXISTS ticket_execution_checkpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      execution_id INTEGER NOT NULL REFERENCES ticket_executions(id) ON DELETE CASCADE,
      assignment_id INTEGER NOT NULL REFERENCES ticket_agent_assignments(id) ON DELETE CASCADE,
      stage TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      candidate TEXT NOT NULL,
      knowledge_revisions TEXT NOT NULL,
      UNIQUE(execution_id, assignment_id, stage, fingerprint)
    );

    CREATE TABLE IF NOT EXISTS ticket_execution_sessions (
      id INTEGER PRIMARY KEY,
      execution_id INTEGER NOT NULL REFERENCES ticket_executions(id) ON DELETE CASCADE,
      assignment_id INTEGER NOT NULL REFERENCES ticket_agent_assignments(id) ON DELETE CASCADE,
      harness TEXT NOT NULL,
      session_hash TEXT NOT NULL,
      checkpoint_id INTEGER NOT NULL REFERENCES ticket_execution_checkpoints(id) ON DELETE CASCADE,
      first_event TEXT NOT NULL,
      last_event TEXT NOT NULL,
      last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      UNIQUE(execution_id, assignment_id, harness, session_hash)
    );

    CREATE INDEX IF NOT EXISTS ticket_execution_sessions_recent_idx
      ON ticket_execution_sessions(execution_id, last_seen_at, id);

    CREATE TABLE IF NOT EXISTS ticket_execution_native_events (
      id INTEGER PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES ticket_execution_sessions(id) ON DELETE CASCADE,
      event TEXT NOT NULL,
      action TEXT,
      subject TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS ticket_execution_native_events_session_idx
      ON ticket_execution_native_events(session_id, id);

    CREATE TABLE IF NOT EXISTS ticket_context_deliveries (
      id INTEGER PRIMARY KEY,
      checkpoint_id INTEGER NOT NULL REFERENCES ticket_execution_checkpoints(id) ON DELETE CASCADE,
      requested_max_bytes INTEGER,
      effective_max_bytes INTEGER NOT NULL,
      response_bytes INTEGER NOT NULL,
      knowledge_revisions TEXT NOT NULL,
      omissions TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ticket_context_deliveries_checkpoint_idx
      ON ticket_context_deliveries(checkpoint_id, id);

    CREATE TABLE IF NOT EXISTS ticket_skill_deliveries (
      id INTEGER PRIMARY KEY,
      execution_id INTEGER NOT NULL REFERENCES ticket_executions(id) ON DELETE CASCADE,
      assignment_id INTEGER NOT NULL REFERENCES ticket_agent_assignments(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      revision TEXT NOT NULL,
      response_bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS ticket_skill_deliveries_execution_idx
      ON ticket_skill_deliveries(execution_id, id);

    CREATE TABLE IF NOT EXISTS ticket_source_deliveries (
      id INTEGER PRIMARY KEY,
      execution_id INTEGER NOT NULL REFERENCES ticket_executions(id) ON DELETE CASCADE,
      assignment_id INTEGER NOT NULL REFERENCES ticket_agent_assignments(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      head TEXT NOT NULL,
      revision TEXT NOT NULL,
      max_bytes INTEGER NOT NULL,
      response_bytes INTEGER NOT NULL,
      omissions TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS ticket_source_deliveries_execution_idx
      ON ticket_source_deliveries(execution_id, id);

    CREATE TABLE IF NOT EXISTS ticket_knowledge_deliveries (
      id INTEGER PRIMARY KEY,
      execution_id INTEGER NOT NULL REFERENCES ticket_executions(id) ON DELETE CASCADE,
      assignment_id INTEGER NOT NULL REFERENCES ticket_agent_assignments(id) ON DELETE CASCADE,
      revision_ids TEXT NOT NULL,
      max_bytes INTEGER NOT NULL,
      response_bytes INTEGER NOT NULL,
      truncated INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS ticket_knowledge_deliveries_execution_idx
      ON ticket_knowledge_deliveries(execution_id, id);

    CREATE TABLE IF NOT EXISTS ticket_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      actor TEXT NOT NULL DEFAULT 'agent',
      rationale TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(ticket_id, version)
    );

    CREATE TABLE IF NOT EXISTS ticket_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      version_id INTEGER REFERENCES ticket_versions(id) ON DELETE SET NULL,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_commits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      commit_hash TEXT NOT NULL,
      parent_hash TEXT,
      branch TEXT,
      message TEXT,
      author TEXT,
      url TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_plan_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      detail TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(ticket_id, position)
    );

    CREATE TABLE IF NOT EXISTS ticket_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      actor TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_version_reasons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version_id INTEGER NOT NULL REFERENCES ticket_versions(id) ON DELETE CASCADE,
      event_id INTEGER NOT NULL REFERENCES ticket_events(id) ON DELETE CASCADE,
      reason_type TEXT NOT NULL,
      actor TEXT NOT NULL,
      excerpt TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(version_id, event_id)
    );

    CREATE INDEX IF NOT EXISTS ticket_versions_ticket_idx ON ticket_versions(ticket_id, version);
    CREATE INDEX IF NOT EXISTS ticket_version_reasons_version_idx ON ticket_version_reasons(version_id);
    CREATE INDEX IF NOT EXISTS ticket_version_reasons_event_idx ON ticket_version_reasons(event_id);

    CREATE TABLE IF NOT EXISTS workspace_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      change TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'user',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_credentials (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      nonce TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      algorithm TEXT NOT NULL,
      key_version INTEGER NOT NULL DEFAULT 1,
      secret_hint TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_auth_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT,
      remote_address TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS workspace_audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      actor TEXT NOT NULL,
      remote_address TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS workspace_auth_sessions_token_hash_idx ON workspace_auth_sessions(token_hash);
    CREATE INDEX IF NOT EXISTS workspace_audit_events_created_at_idx ON workspace_audit_events(created_at DESC);
  `);
  ensureColumn(db, "workflow_run_gates", "target_ref", "TEXT");
  ensureColumn(db, "tickets", "type", "TEXT NOT NULL DEFAULT 'group'");
  ensureColumn(db, "tickets", "parent_id", "INTEGER REFERENCES tickets(id) ON DELETE SET NULL");
  ensureColumn(db, "tickets", "progress_percent", "INTEGER");
  ensureColumn(db, "tickets", "pr_url", "TEXT");
  ensureColumn(db, "tickets", "pr_number", "TEXT");
  ensureColumn(db, "tickets", "pr_status", "TEXT");
  ensureColumn(db, "tickets", "pipeline_status", "TEXT");
  ensureColumn(db, "tickets", "pipeline_url", "TEXT");
  ensureColumn(db, "tickets", "action_items", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "tickets", "user_comments", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "tickets", "open_questions", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "tickets", "source_evidence", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "tickets", "kind", "TEXT");
  ensureColumn(db, "tickets", "local_review", "TEXT NOT NULL DEFAULT 'pending'");
  ensureColumn(db, "tickets", "local_review_note", "TEXT NOT NULL DEFAULT ''");
  // The workflow a started task follows, and the last workspace revision it has seen.
  ensureColumn(db, "tickets", "workflow_name", "TEXT");
  ensureColumn(db, "tickets", "workflow_version", "TEXT");
  ensureColumn(db, "tickets", "workspace_revision", "INTEGER");
  ensureColumn(db, "ticket_commits", "url", "TEXT");
  ensureColumn(db, "ticket_revisions", "version_id", "INTEGER REFERENCES ticket_versions(id) ON DELETE SET NULL");
  ensureColumn(db, "runtime_auto_assignments", "agent_type", "TEXT");
  ensureColumn(db, "runtime_auto_assignments", "session_id", "TEXT");
  ensureColumn(db, "runtime_auto_assignments", "lease_expires", "INTEGER");
  ensureColumn(db, "runtime_continuations", "question", "TEXT");
  ensureColumn(db, "runtime_continuations", "reply_id", "TEXT");
  migrateTicketTypeAliases(db);
  backfillPlanSteps(db);
  backfillTicketVersions(db);
  ensureColumn(db, "tickets", "evidence_kind", "TEXT");
  ensureColumn(db, "tickets", "approved_knowledge_revision_id", "INTEGER");
  ensureColumn(db, "tickets", "verification_event_id", "INTEGER");
  ensureColumn(db, "tickets", "review_verification_event_id", "INTEGER");
  ensureColumn(db, "tickets", "candidate_gate_required", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "ticket_executions", "workflow_version", "INTEGER NOT NULL DEFAULT 1");
  db.exec("CREATE INDEX IF NOT EXISTS tickets_parent_idx ON tickets(parent_id)");
  initializeTicketKnowledge(db);
  ensureColumn(db, "tickets", "descendant_total", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "tickets", "descendant_closed", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "tickets", "auto_closed_from", "TEXT");
  return ensureColumn(db, "tickets", "descendant_progress_percent", "INTEGER");
}

// Older databases used US / use_case / uat_feedback / qc_feedback ticket types.
function migrateTicketTypeAliases(db: DatabaseSync) {
  db.exec(`
    UPDATE tickets SET type = 'group' WHERE type = 'US';
    UPDATE tickets SET type = 'feature' WHERE type = 'use_case';
    UPDATE tickets SET type = CASE WHEN parent_id IS NULL THEN 'group' ELSE 'feature' END
      WHERE type IN ('uat_feedback', 'qc_feedback');
  `);
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((row) => row.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  }
  return false;
}
