import { policyDecisionsSchema } from "./policy-decisions.ts";
import { artifactSchema } from "./artifact-schema.ts";
import type { DatabaseSync } from "node:sqlite";
import { contextReplaySchema, workflowReadinessSchema, workflowRuntimeSchema } from "./workflow-runtime-schema.ts";
import { sourceImportsSchema, sourceRefreshSchema } from "./source-imports.ts";
import { knowledgeIndexSchema } from "./knowledge-index-schema.ts";
import { knowledgeAssertionSchema } from "./knowledge-schema.ts";
import { decisionChangeSchema, decisionLinkChangeSchema } from "./decision-changes.ts";
import { invariantWaiverSchema } from "./invariant-waivers.ts";
import { sourceChangeSchema } from "./source-changes.ts";
import { gitWorktreeSchema } from "./git-worktrees.ts";
import { gitCommitSchema } from "./git-commits.ts";
import { workflowNotificationSchema } from "./workflow-notifications.ts";

const migrations = [
  {
    name: "agent_ticket_reviews",
    sql: `
    CREATE TABLE IF NOT EXISTS sdd_agent_ticket_reviews (
      ticket_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      project_id TEXT NOT NULL,
      document TEXT NOT NULL,
      PRIMARY KEY (ticket_id, revision),
      UNIQUE (ticket_id, revision, content_hash, project_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sdd_executable_tickets (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      project_id TEXT NOT NULL,
      document TEXT NOT NULL,
      FOREIGN KEY (ticket_id, revision, content_hash, project_id)
        REFERENCES sdd_agent_ticket_reviews (ticket_id, revision, content_hash, project_id),
      UNIQUE (ticket_id, revision)
    ) STRICT;
  `,
  },
  {
    name: "local_project_authority",
    sql: `
    CREATE TABLE sdd_projects (
      id TEXT PRIMARY KEY,
      policy TEXT NOT NULL,
      configuration TEXT NOT NULL
    ) STRICT;
    CREATE TABLE sdd_local_actors (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('human', 'agent', 'service', 'runner')),
      disabled_at TEXT
    ) STRICT;
    CREATE TABLE sdd_project_memberships (
      project_id TEXT NOT NULL REFERENCES sdd_projects(id),
      actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
      role TEXT NOT NULL CHECK (role IN ('viewer', 'developer', 'approver', 'project_admin', 'space_admin')),
      PRIMARY KEY (project_id, actor_id, role)
    ) STRICT;
  `,
  },
  {
    name: "local_machine_credentials",
    sql: `
    CREATE TABLE sdd_machine_credentials (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
      project_id TEXT NOT NULL REFERENCES sdd_projects(id),
      actions TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    ) STRICT;
  `,
  },
  {
    name: "knowledge_entity_revisions",
    sql: `
    CREATE TABLE sdd_knowledge_entities (
      project_id TEXT NOT NULL REFERENCES sdd_projects(id),
      entity_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      PRIMARY KEY (project_id, entity_id)
    ) STRICT;
    CREATE TABLE sdd_knowledge_entity_revisions (
      project_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      document TEXT NOT NULL,
      PRIMARY KEY (project_id, entity_id, revision),
      UNIQUE (project_id, entity_id, revision, content_hash),
      FOREIGN KEY (project_id, entity_id) REFERENCES sdd_knowledge_entities (project_id, entity_id)
    ) STRICT;
  `,
  },
  {
    name: "knowledge_assertions_and_provenance",
    sql: knowledgeAssertionSchema,
  },
  {
    name: "project_config_revisions",
    sql: `
    CREATE TABLE sdd_config_revisions (
      project_id TEXT NOT NULL REFERENCES sdd_projects(id),
      revision INTEGER NOT NULL CHECK (revision > 0),
      content_hash TEXT NOT NULL,
      document TEXT NOT NULL,
      actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, revision),
      UNIQUE (project_id, revision, content_hash)
    ) STRICT;
    CREATE TABLE sdd_workflow_definitions (
      project_id TEXT NOT NULL REFERENCES sdd_projects(id),
      workflow_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      content_hash TEXT NOT NULL,
      PRIMARY KEY (project_id, workflow_id, revision)
    ) STRICT;
    CREATE TABLE sdd_config_activations (
      id INTEGER PRIMARY KEY,
      project_id TEXT NOT NULL,
      config_revision INTEGER NOT NULL,
      config_hash TEXT NOT NULL,
      previous_ref TEXT NOT NULL,
      operation TEXT NOT NULL CHECK (operation IN ('activate', 'rollback')),
      actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
      occurred_at TEXT NOT NULL,
      FOREIGN KEY (project_id, config_revision, config_hash)
        REFERENCES sdd_config_revisions(project_id, revision, content_hash)
    ) STRICT;
  `,
  },
  { name: "durable_workflow_runs", sql: workflowRuntimeSchema },
  {
    name: "workflow_context_and_effect_approvals",
    sql: workflowReadinessSchema,
  },
  {
    name: "local_human_credentials",
    sql: `
      CREATE TABLE sdd_local_human_credentials (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES sdd_projects(id),
        actor_id TEXT NOT NULL REFERENCES sdd_local_actors(id),
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      ) STRICT;
    `,
  },
  { name: "artifact_and_evidence_storage", sql: artifactSchema },
  { name: "knowledge_full_text_index", sql: knowledgeIndexSchema },
  { name: "source_import_history", sql: sourceImportsSchema },
  { name: "managed_policy_decisions", sql: policyDecisionsSchema },
  { name: "source_refresh_availability", sql: sourceRefreshSchema },
  { name: "invariant_waiver_history", sql: invariantWaiverSchema },
  { name: "source_change_reviews", sql: sourceChangeSchema },
  { name: "decision_change_reviews", sql: decisionChangeSchema },
  { name: "decision_link_change_reviews", sql: decisionLinkChangeSchema },
  { name: "context_replay_graphs", sql: contextReplaySchema },
  { name: "execution_worktrees", sql: gitWorktreeSchema },
  { name: "git_commit_approvals", sql: gitCommitSchema },
  { name: "workflow_notification_receipts", sql: workflowNotificationSchema },
];

// Call while holding the workspace's SQLite write transaction so schema
// changes, the migration ledger, and legacy startup all commit together.
export function applySddMigrations(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sdd_schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);
  const applied = db.prepare("SELECT version, name FROM sdd_schema_migrations ORDER BY version").all();
  for (const [index, migration] of applied.entries()) {
    if (migration.version !== index + 1 || migrations[index]?.name !== migration.name) {
      throw new Error(`Unsupported SDD schema migration: ${migration.version} (${migration.name})`);
    }
  }
  const record = db.prepare("INSERT INTO sdd_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)");
  for (const [index, migration] of migrations.entries()) {
    if (index < applied.length) continue;
    db.exec(migration.sql);
    record.run(index + 1, migration.name, new Date().toISOString());
  }
}
