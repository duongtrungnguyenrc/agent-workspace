import { backfillApprovedTicketQueue } from "../../tickets/persistence/ticket-approval.ts";
import { reconcileTicketHierarchy } from "../../tickets/persistence/ticket-hierarchy.ts";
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
      backfillApprovedTicketQueue(db, new Date().toISOString());
      if (backfillHierarchy) {
        const parents = db
          .prepare(
            `
          SELECT DISTINCT parent_id FROM tickets ticket
          WHERE parent_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM tickets child WHERE child.parent_id = ticket.id)
        `,
          )
          .all();
        reconcileTicketHierarchy(
          db,
          parents.map(({ parent_id }) => Number(parent_id)),
          canAutoClose,
          new Date().toISOString(),
        );
      }
    });
    return db;
  } catch (error) {
    // Closing the connection rolls back any unfinished startup migration.
    db.close();
    throw error;
  }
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
  migrateTicketTypeAliases(db);
  backfillPlanSteps(db);
  backfillTicketVersions(db);
  ensureColumn(db, "tickets", "evidence_kind", "TEXT");
  ensureColumn(db, "tickets", "approved_knowledge_revision_id", "INTEGER");
  ensureColumn(db, "tickets", "verification_event_id", "INTEGER");
  ensureColumn(db, "tickets", "review_verification_event_id", "INTEGER");
  ensureColumn(db, "tickets", "candidate_gate_required", "INTEGER NOT NULL DEFAULT 0");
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
