import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backfillPlanSteps } from "../../tickets/persistence/ticket-plan.ts";
import { applySddMigrations } from "./migrations.ts";
import { writeTransaction } from "./transaction.ts";

export function openWorkspaceDatabase(path: string) {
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
      initializeSchema(db);
      applySddMigrations(db);
    });
    return db;
  } catch (error) {
    // Closing the connection rolls back any unfinished startup migration.
    db.close();
    throw error;
  }
}

function initializeSchema(db: DatabaseSync) {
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

    CREATE TABLE IF NOT EXISTS ticket_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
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

    CREATE TABLE IF NOT EXISTS gateway_credentials (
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

    CREATE TABLE IF NOT EXISTS gateway_auth_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT,
      remote_address TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS gateway_audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      actor TEXT NOT NULL,
      remote_address TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      protocol TEXT NOT NULL,
      base_url TEXT NOT NULL,
      credential_id TEXT REFERENCES gateway_credentials(id) ON DELETE SET NULL,
      timeout_ms INTEGER NOT NULL DEFAULT 30000,
      runtime_env TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      health_status TEXT NOT NULL DEFAULT 'unknown',
      health_checked_at TEXT,
      health_latency_ms INTEGER,
      health_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_models (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL REFERENCES gateway_providers(id) ON DELETE CASCADE,
      upstream_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      capabilities TEXT NOT NULL,
      pricing TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(provider_id, upstream_id)
    );

    CREATE TABLE IF NOT EXISTS gateway_routes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      model_id TEXT NOT NULL REFERENCES gateway_models(id) ON DELETE CASCADE,
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_policies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      strategy TEXT NOT NULL CHECK(strategy IN ('fixed','capability','fallback','weighted')),
      targets TEXT NOT NULL DEFAULT '[]',
      requirements TEXT NOT NULL DEFAULT '{}',
      max_estimated_cost_usd REAL,
      max_concurrency INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_workspaces (
      id TEXT PRIMARY KEY,
      root TEXT NOT NULL,
      permission_mode TEXT NOT NULL CHECK(permission_mode IN ('read-only','workspace-write','full-workspace')),
      network_mode TEXT NOT NULL CHECK(network_mode IN ('restricted','enabled')),
      approval_mode TEXT NOT NULL CHECK(approval_mode IN ('untrusted','on-failure','on-request','never')),
      reasoning_effort TEXT NOT NULL DEFAULT 'medium' CHECK(reasoning_effort IN ('low','medium','high')),
      web_search INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_runs (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES gateway_conversations(id) ON DELETE CASCADE,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK(kind IN ('proxy','agent')),
      status TEXT NOT NULL CHECK(status IN ('queued','routing','connecting','streaming','starting','running','waiting_for_input','stopping','completed','failed','cancelled','interrupted','orphaned')),
      idempotency_key TEXT UNIQUE,
      provider_id TEXT REFERENCES gateway_providers(id) ON DELETE SET NULL,
      model_id TEXT REFERENCES gateway_models(id) ON DELETE SET NULL,
      route_id TEXT REFERENCES gateway_routes(id) ON DELETE SET NULL,
      runtime_id TEXT,
      context_snapshot TEXT NOT NULL DEFAULT '{}',
      retry_of TEXT REFERENCES gateway_runs(id) ON DELETE SET NULL,
      cancel_requested_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS gateway_agent_sessions (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE REFERENCES gateway_runs(id) ON DELETE CASCADE,
      runtime_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL REFERENCES gateway_workspaces(id) ON DELETE RESTRICT,
      status TEXT NOT NULL CHECK(status IN ('queued','starting','running','waiting_for_input','stopping','completed','failed','cancelled','interrupted','orphaned')),
      resume_id TEXT,
      process_id INTEGER,
      started_at TEXT,
      last_seen_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS gateway_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES gateway_conversations(id) ON DELETE CASCADE,
      run_id TEXT REFERENCES gateway_runs(id) ON DELETE SET NULL,
      sequence INTEGER NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('system','user','assistant','tool')),
      content TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE(conversation_id, sequence)
    );

    CREATE TABLE IF NOT EXISTS gateway_run_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES gateway_runs(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE(run_id, sequence)
    );

    CREATE TABLE IF NOT EXISTS assist_suggestions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','accepted','dismissed','failed')),
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      model_id TEXT NOT NULL DEFAULT '',
      run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS assist_suggestions_subject ON assist_suggestions(subject_type, subject_id, status);

    CREATE TABLE IF NOT EXISTS ticket_embeddings (
      ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
      model_id TEXT NOT NULL,
      digest TEXT NOT NULL,
      vector TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_inputs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gateway_agent_sessions(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      request_kind TEXT NOT NULL DEFAULT 'text',
      metadata TEXT NOT NULL DEFAULT '{}',
      sensitive INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','answered','delivered','cancelled')),
      response TEXT,
      created_at TEXT NOT NULL,
      answered_at TEXT,
      UNIQUE(session_id, request_id)
    );

    CREATE TABLE IF NOT EXISTS gateway_tool_activity (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES gateway_runs(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('requested','running','completed','failed','cancelled')),
      summary TEXT NOT NULL DEFAULT '',
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_usage (
      run_id TEXT PRIMARY KEY REFERENCES gateway_runs(id) ON DELETE CASCADE,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL,
      latency_ms INTEGER,
      final INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_execution_leases (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE REFERENCES gateway_runs(id) ON DELETE CASCADE,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('primary','specialist','aggregation')),
      specialist_key TEXT,
      parent_lease_id TEXT REFERENCES gateway_execution_leases(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('pending','leased','running','completed','failed','cancelled','expired')),
      idempotency_key TEXT NOT NULL UNIQUE,
      attempt INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 0,
      leased_by TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS gateway_limits (
      id TEXT PRIMARY KEY,
      scope_type TEXT NOT NULL CHECK(scope_type IN ('global','provider','model','runtime','policy')),
      scope_id TEXT NOT NULL DEFAULT '',
      budget_usd REAL,
      max_concurrency INTEGER,
      timeout_ms INTEGER,
      max_retries INTEGER,
      retention_days INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(scope_type, scope_id)
    );

    CREATE INDEX IF NOT EXISTS gateway_execution_leases_state_idx ON gateway_execution_leases(state, priority DESC, created_at);
    CREATE INDEX IF NOT EXISTS gateway_execution_leases_ticket_idx ON gateway_execution_leases(ticket_id, created_at);
    CREATE INDEX IF NOT EXISTS gateway_limits_scope_idx ON gateway_limits(scope_type, scope_id, enabled);

    CREATE INDEX IF NOT EXISTS gateway_auth_sessions_token_hash_idx ON gateway_auth_sessions(token_hash);
    CREATE INDEX IF NOT EXISTS gateway_audit_events_created_at_idx ON gateway_audit_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS gateway_models_provider_idx ON gateway_models(provider_id, enabled);
    CREATE INDEX IF NOT EXISTS gateway_routes_model_idx ON gateway_routes(model_id, enabled);
    CREATE INDEX IF NOT EXISTS gateway_policies_enabled_idx ON gateway_policies(enabled, name);
    CREATE INDEX IF NOT EXISTS gateway_providers_enabled_idx ON gateway_providers(enabled);
    CREATE INDEX IF NOT EXISTS gateway_conversations_ticket_idx ON gateway_conversations(ticket_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS gateway_runs_conversation_idx ON gateway_runs(conversation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS gateway_runs_status_idx ON gateway_runs(status, updated_at);
    CREATE INDEX IF NOT EXISTS gateway_messages_conversation_idx ON gateway_messages(conversation_id, sequence);
    CREATE INDEX IF NOT EXISTS gateway_run_events_run_idx ON gateway_run_events(run_id, sequence);
    CREATE INDEX IF NOT EXISTS gateway_sessions_status_idx ON gateway_agent_sessions(status, last_seen_at);
    CREATE INDEX IF NOT EXISTS gateway_inputs_pending_idx ON gateway_inputs(session_id, status, created_at);
    CREATE INDEX IF NOT EXISTS gateway_tool_run_idx ON gateway_tool_activity(run_id, updated_at);
  `);
  ensureColumn(db, "gateway_providers", "runtime_env", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, "gateway_workspaces", "reasoning_effort", "TEXT NOT NULL DEFAULT 'medium'");
  ensureColumn(db, "gateway_workspaces", "web_search", "INTEGER NOT NULL DEFAULT 0");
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
  ensureColumn(db, "gateway_inputs", "request_kind", "TEXT NOT NULL DEFAULT 'text'");
  ensureColumn(db, "gateway_inputs", "metadata", "TEXT NOT NULL DEFAULT '{}'");
  migrateTicketTypeAliases(db);
  backfillPlanSteps(db);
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
  }
}
