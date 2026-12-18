import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error the workspace backup scripts are JavaScript
import { backupWorkspace, restoreWorkspace } from "../../../scripts/workspace-backup.mjs";
import { createArtifactBlobs } from "../../sdd/filesystem/artifact-blobs.ts";

const cli = fileURLToPath(new URL("../../cli/index.mjs", import.meta.url));
const backupScript = fileURLToPath(new URL("../../../scripts/backup-workspace.mjs", import.meta.url));

test("a workspace bundle restores referenced artifact bytes and rejects corrupted blobs", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-workspace-recovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "live.sqlite");
  const bundle = join(root, "bundle");
  const artifactDirectory = "sdd-artifacts";
  const bytes = Buffer.from("synthetic verification evidence");
  const hash = createArtifactBlobs(join(root, artifactDirectory)).put(bytes);

  const live = new DatabaseSync(source);
  try {
    live.exec("PRAGMA journal_mode = WAL; CREATE TABLE sdd_artifacts (hash TEXT NOT NULL, size INTEGER NOT NULL)");
    live.prepare("INSERT INTO sdd_artifacts VALUES (?, ?)").run(hash, bytes.length);
    await backupWorkspace(source, bundle);
  } finally {
    live.close();
  }

  const destination = join(root, "restored");
  await restoreWorkspace(bundle, destination);
  const restored = new DatabaseSync(join(destination, "workspace.sqlite"), {
    readOnly: true,
  });
  try {
    const metadata = restored.prepare("SELECT hash, size FROM sdd_artifacts").get();
    assert.equal(metadata?.hash, hash);
    assert.equal(metadata?.size, bytes.length);
    assert.deepEqual(createArtifactBlobs(join(destination, artifactDirectory)).read(hash), bytes);
  } finally {
    restored.close();
  }

  writeFileSync(join(bundle, artifactDirectory, hash), "corrupted blob");
  const rejected = join(root, "rejected");
  await assert.rejects(restoreWorkspace(bundle, rejected), /content hash does not match/);
  assert.equal(existsSync(rejected), false);
});

test("a legacy WAL database can be backed up and migrated through the CLI", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sdd-baseline-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, "legacy.sqlite");
  const backupPath = join(directory, "backup.sqlite");

  function run(dbPath: string, script: string, ...args: string[]) {
    return spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { ...process.env, SDD_DB: dbPath },
    });
  }

  const initialized = run(livePath, cli, "list", "--json");
  assert.equal(initialized.status, 0, initialized.stderr);

  const live = new DatabaseSync(livePath);
  try {
    // Keep the writer open and disable automatic checkpointing so the backup
    // has to pick up the legacy change from the WAL.
    live.exec(`
      PRAGMA wal_autocheckpoint = 0;
      DROP TABLE sdd_context_replay_graphs;
      DROP TABLE sdd_workflow_notification_receipts;
      DROP TABLE sdd_git_commit_approvals;
      DROP TABLE sdd_git_commit_candidates;
      DROP TABLE sdd_execution_worktrees;
      DROP TABLE sdd_source_change_reviews;
      DROP TABLE sdd_decision_link_change_reviews;
      DROP TABLE sdd_decision_link_changes;
      DROP TABLE sdd_decision_change_reviews;
      DROP TABLE sdd_decision_changes;
      DROP TABLE sdd_source_changes;
      DROP TABLE sdd_invariant_waivers;
      DROP TABLE sdd_evidence;
      DROP TABLE sdd_artifacts;
      DROP TABLE sdd_local_human_credentials;
      DROP TABLE sdd_workflow_effect_approvals;
      DROP TABLE sdd_workflow_context_sessions;
      DROP TABLE sdd_workflow_commands;
      DROP TABLE sdd_workflow_events;
      DROP TABLE sdd_workflow_steps;
      DROP TABLE sdd_workflow_runs;
      DROP TABLE sdd_config_activations;
      DROP TABLE sdd_workflow_definitions;
      DROP TABLE sdd_config_revisions;
      DROP TABLE sdd_policy_decisions;
      DROP TABLE sdd_knowledge_fts;
      DROP TABLE sdd_source_imports;
      DROP TABLE sdd_source_refreshes;
      DROP TABLE sdd_knowledge_evidence_refs;
      DROP TABLE sdd_knowledge_citations;
      DROP TABLE sdd_knowledge_assertions;
      DROP TABLE sdd_source_snapshots;
      DROP TABLE sdd_knowledge_entity_revisions;
      DROP TABLE sdd_knowledge_entities;
      DROP TABLE sdd_machine_credentials;
      DROP TABLE sdd_project_memberships;
      DROP TABLE sdd_local_actors;
      DROP TABLE sdd_projects;
      DROP TABLE sdd_executable_tickets;
      DROP TABLE sdd_agent_ticket_reviews;
      DROP TABLE sdd_schema_migrations;
      ALTER TABLE tickets DROP COLUMN workspace_revision;
      INSERT INTO tickets (id, title, type, created_at, updated_at)
      VALUES (42, 'Legacy ticket', 'US', '2026-01-01', '2026-01-01');
    `);

    const captured = run(livePath, backupScript, backupPath);
    assert.equal(captured.status, 0, captured.stderr);
    assert.match(run(livePath, backupScript, backupPath).stderr, /EEXIST/);
  } finally {
    live.close();
  }

  const before = new DatabaseSync(backupPath, { readOnly: true });
  try {
    assert.equal(before.prepare("SELECT type FROM tickets WHERE id = 42").get()?.type, "US");
  } finally {
    before.close();
  }

  const interrupted = new DatabaseSync(backupPath);
  try {
    interrupted.exec(`
      CREATE TRIGGER reject_legacy_migration
      BEFORE UPDATE OF type ON tickets
      BEGIN
        SELECT RAISE(ABORT, 'fixture migration interrupted');
      END;
    `);
    const failed = run(backupPath, cli, "get", "42", "--json");
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /fixture migration interrupted/);
    assert.equal(
      interrupted
        .prepare("PRAGMA table_info(tickets)")
        .all()
        .some(({ name }) => name === "workspace_revision"),
      false,
    );
    interrupted.exec("DROP TRIGGER reject_legacy_migration");
  } finally {
    interrupted.close();
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const migrated = run(backupPath, cli, "get", "42", "--json");
    assert.equal(migrated.status, 0, migrated.stderr);
    assert.equal(JSON.parse(migrated.stdout).title, "Legacy ticket");
  }

  const after = new DatabaseSync(backupPath, { readOnly: true });
  try {
    const ticket = after.prepare("SELECT type, workspace_revision FROM tickets WHERE id = 42").get();
    assert.equal(ticket?.type, "group");
    assert.equal(ticket?.workspace_revision, null);
    assert.deepEqual(
      after
        .prepare("SELECT name FROM sdd_schema_migrations ORDER BY version")
        .all()
        .map(({ name }) => name),
      [
        "agent_ticket_reviews",
        "local_project_authority",
        "local_machine_credentials",
        "knowledge_entity_revisions",
        "knowledge_assertions_and_provenance",
        "project_config_revisions",
        "durable_workflow_runs",
        "workflow_context_and_effect_approvals",
        "local_human_credentials",
        "artifact_and_evidence_storage",
        "knowledge_full_text_index",
        "source_import_history",
        "managed_policy_decisions",
        "source_refresh_availability",
        "invariant_waiver_history",
        "source_change_reviews",
        "decision_change_reviews",
        "decision_link_change_reviews",
        "context_replay_graphs",
        "execution_worktrees",
        "git_commit_approvals",
        "workflow_notification_receipts",
      ],
    );
    assert.deepEqual(after.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    after.close();
  }
});

test("legacy CLI approval and audit commit together, and editing the plan invalidates approval", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sdd-legacy-approval-"));
  let fixtureDatabase: DatabaseSync | undefined;
  t.after(() => {
    fixtureDatabase?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const dbPath = join(directory, "legacy-approval.sqlite");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, SDD_DB: dbPath },
    });

  const create = run(
    "create",
    "--title",
    "Review transaction",
    "--type",
    "task",
    "--specification",
    "Approval must be recorded",
    "--execution-plan",
    "- [ ] First plan",
    "--json",
  );
  assert.equal(create.status, 0, create.stderr);
  const id = String(JSON.parse(create.stdout).id);
  const search = run("smart-search", `sdd-${id}`, "--json");
  assert.equal(search.status, 0, search.stderr);
  const [match] = JSON.parse(search.stdout).results;
  assert.equal(String(match.ticket.id), id);
  assert.ok(match.matched_fields.includes("id"));
  const db = new DatabaseSync(dbPath);
  fixtureDatabase = db;
  db.exec(`
    CREATE TRIGGER interrupt_approval_event BEFORE INSERT ON ticket_events
    WHEN NEW.type = 'ticket.approved'
    BEGIN
      SELECT RAISE(FAIL, 'audit write interrupted');
    END;
  `);
  const interrupted = run("approve", id, "--json");
  assert.notEqual(interrupted.status, 0);
  assert.match(interrupted.stderr, /audit write interrupted/);

  const state = db.prepare("SELECT user_reviewed, approved_revision_id FROM tickets WHERE id = ?");
  assert.equal(state.get(id)?.user_reviewed, 0);
  assert.equal(state.get(id)?.approved_revision_id, null);
  db.exec("DROP TRIGGER interrupt_approval_event");

  const approved = run("approve", id, "--actor", "reviewer-1", "--json");
  assert.equal(approved.status, 0, approved.stderr);
  const recorded = state.get(id);
  assert.equal(recorded?.user_reviewed, 1);
  const event = db
    .prepare("SELECT actor, payload FROM ticket_events WHERE ticket_id = ? AND type = 'ticket.approved'")
    .get(id);
  assert.equal(event?.actor, "reviewer-1");
  assert.equal(JSON.parse(String(event?.payload)).approved_revision_id, recorded?.approved_revision_id);

  const revise = () => run("update", id, "--execution-plan", "- [ ] Revised plan", "--json");
  const readPlan = () => ({
    ticket: db.prepare("SELECT execution_plan, progress_percent FROM tickets WHERE id = ?").get(id),
    steps: db.prepare("SELECT * FROM ticket_plan_steps WHERE ticket_id = ? ORDER BY position").all(id),
    revisions: db.prepare("SELECT * FROM ticket_revisions WHERE ticket_id = ? ORDER BY id").all(id),
    events: db.prepare("SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY id").all(id),
  });
  const originalPlan = readPlan();
  db.exec(`
    CREATE TRIGGER interrupt_plan_step BEFORE INSERT ON ticket_plan_steps
    BEGIN
      SELECT RAISE(FAIL, 'plan step write interrupted');
    END;
  `);
  const failedRevision = revise();
  assert.notEqual(failedRevision.status, 0);
  assert.match(failedRevision.stderr, /plan step write interrupted/);
  assert.deepEqual(state.get(id), recorded);
  assert.deepEqual(readPlan(), originalPlan);
  db.exec("DROP TRIGGER interrupt_plan_step");

  const revised = revise();
  assert.equal(revised.status, 0, revised.stderr);
  assert.equal(state.get(id)?.user_reviewed, 0);
  assert.equal(state.get(id)?.approved_revision_id, null);

  const status = db.prepare("SELECT status, updated_at FROM tickets WHERE id = ?");
  const beforeHold = status.get(id);
  db.exec(`
    CREATE TRIGGER interrupt_status_event BEFORE INSERT ON ticket_events
    WHEN NEW.type = 'ticket.status_changed'
    BEGIN
      SELECT RAISE(FAIL, 'status audit interrupted');
    END;
  `);
  const failedHold = run("hold", id, "--json");
  assert.notEqual(failedHold.status, 0);
  assert.match(failedHold.stderr, /status audit interrupted/);
  assert.deepEqual(status.get(id), beforeHold);
  db.exec("DROP TRIGGER interrupt_status_event");
  const held = run("hold", id, "--json");
  assert.equal(held.status, 0, held.stderr);
  assert.equal(status.get(id)?.status, "hold");

  const rowCounts = () =>
    db
      .prepare(
        `
      SELECT (SELECT COUNT(*) FROM tickets) AS tickets,
             (SELECT COUNT(*) FROM ticket_revisions) AS revisions,
             (SELECT COUNT(*) FROM ticket_plan_steps) AS steps,
             (SELECT COUNT(*) FROM ticket_events) AS events
    `,
      )
      .get();
  const beforeCreate = rowCounts();
  db.exec(`
    CREATE TRIGGER interrupt_create_event BEFORE INSERT ON ticket_events
    WHEN NEW.type = 'ticket.created'
    BEGIN
      SELECT RAISE(FAIL, 'create audit interrupted');
    END;
  `);
  const failedCreate = run(
    "create",
    "--title",
    "Interrupted creation",
    "--type",
    "task",
    "--specification",
    "Write the audit record",
    "--execution-plan",
    "- [ ] Create",
    "--json",
  );
  assert.notEqual(failedCreate.status, 0);
  assert.match(failedCreate.stderr, /create audit interrupted/);
  assert.deepEqual(rowCounts(), beforeCreate);
});

test("workspace upgrade retains security records and stops creating model execution tables", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-workspace-security-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "workspace.sqlite");
  const run = () =>
    spawnSync(process.execPath, [cli, "list", "--json"], {
      env: { ...process.env, SDD_DB: path },
      encoding: "utf8",
    });
  assert.equal(run().status, 0);
  const original = new DatabaseSync(path);
  assert.equal(
    original.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE name LIKE 'gateway_%'").get()!.count,
    0,
  );
  original.exec(`
    ALTER TABLE workspace_credentials RENAME TO gateway_credentials;
    ALTER TABLE workspace_auth_sessions RENAME TO gateway_auth_sessions;
    ALTER TABLE workspace_audit_events RENAME TO gateway_audit_events;
    INSERT INTO gateway_audit_events(action,status,actor,created_at) VALUES ('sdd.test','succeeded','test','2026-01-01');
    INSERT INTO workspace_settings(key,value,updated_at) VALUES ('gateway_lan_enabled','true','2026-01-01');
    CREATE TABLE gateway_runs(id TEXT PRIMARY KEY);
    INSERT INTO gateway_runs VALUES ('historical-run');
  `);
  original.close();
  const upgraded = run();
  assert.equal(upgraded.status, 0, upgraded.stderr);
  const db = new DatabaseSync(path);
  try {
    assert.equal(db.prepare("SELECT action FROM workspace_audit_events").get()!.action, "sdd.test");
    assert.equal(
      db.prepare("SELECT value FROM workspace_settings WHERE key = 'workspace_lan_enabled'").get()!.value,
      "true",
    );
    assert.equal(db.prepare("SELECT id FROM gateway_runs").get()!.id, "historical-run");
    assert.equal(
      db.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE name = 'gateway_providers'").get()!.count,
      0,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
