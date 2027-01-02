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
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";

const cli = fileURLToPath(new URL("../../cli/index.mjs", import.meta.url));
const backupScript = fileURLToPath(new URL("../../../scripts/backup-workspace.mjs", import.meta.url));

test("an upgrade preserves current review requests and human confirmations", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sdd-review-upgrade-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "workspace.sqlite");
  const stamp = "2026-01-01";
  const legacy = openWorkspaceDatabase(path);
  try {
    const ticket = legacy.prepare(`
      INSERT INTO tickets (id, title, type, status, user_reviewed, local_review, candidate_gate_required, created_at, updated_at)
      VALUES (?, 'Review fixture', 'task', ?, 1, ?, 1, ?, ?)
    `);
    const revision = legacy.prepare(`
      INSERT INTO ticket_knowledge_revisions (ticket_id, revision, actor, document, created_at)
      VALUES (?, 1, 'user', '{}', ?)
    `);
    const event = legacy.prepare(`
      INSERT INTO ticket_events (ticket_id, type, actor, payload, created_at) VALUES (?, ?, ?, ?, ?)
    `);
    for (const [id, status, review, actor, stale] of [
      [1, "in_review", "confirmed", "user", false],
      [2, "in_progress", "confirmed", "user", false],
      [3, "in_review", "confirmed", "user", true],
      [4, "in_review", "confirmed", "agent", false],
      [5, "hold", "confirmed", "user", false],
      [6, "in_progress", "requested", "agent", false],
      [7, "in_progress", "requested", "agent", true],
      [8, "hold", "requested", "agent", false],
    ] as const) {
      ticket.run(id, status, review, stamp, stamp);
      const revisionId = Number(revision.run(id, stamp).lastInsertRowid);
      const approvalId = Number(event.run(id, "ticket.approved", "user", "{}", stamp).lastInsertRowid);
      const commit = "a".repeat(40);
      const verificationId = Number(
        event.run(
          id,
          "ticket.verification_recorded",
          "agent",
          JSON.stringify({
            passed: true,
            commit,
            approval_event_id: approvalId,
            knowledge_revision_id: revisionId,
          }),
          stamp,
        ).lastInsertRowid,
      );
      event.run(
        id,
        `ticket.local_review_${review}`,
        actor,
        JSON.stringify({
          commit,
          verification_event_id: stale ? verificationId + 1 : verificationId,
          knowledge_revision_id: revisionId,
        }),
        stamp,
      );
      legacy
        .prepare(
          `
        UPDATE tickets SET approved_knowledge_revision_id = ?, verification_event_id = ?, review_verification_event_id = ?
        WHERE id = ?
      `,
        )
        .run(revisionId, verificationId, verificationId, id);
    }
    legacy.exec("DELETE FROM workspace_settings WHERE key = 'ticket_review_status_migrated'");
  } finally {
    legacy.close();
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const upgraded = openWorkspaceDatabase(path);
    try {
      assert.deepEqual(
        upgraded
          .prepare("SELECT status FROM tickets ORDER BY id")
          .all()
          .map(({ status }) => status),
        ["ready_to_deliver", "ready_to_deliver", "in_review", "in_review", "hold", "in_review", "in_progress", "hold"],
        "upgrade-current-human-review",
      );
      assert.equal(
        upgraded.prepare("SELECT count(*) AS n FROM ticket_events WHERE type = 'ticket.review_status_migrated'").get()
          ?.n,
        3,
      );
    } finally {
      upgraded.close();
    }
  }
});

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
    assert.equal(
      after.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE name LIKE 'sdd_workflow_%'").get()?.count,
      0,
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

  const state = db.prepare("SELECT user_reviewed, approved_revision_id, status FROM tickets WHERE id = ?");
  assert.equal(state.get(id)?.user_reviewed, 0);
  assert.equal(state.get(id)?.approved_revision_id, null);
  assert.equal(state.get(id)?.status, "open");
  db.exec("DROP TRIGGER interrupt_approval_event");

  const approved = run("approve", id, "--actor", "reviewer-1", "--json");
  assert.equal(approved.status, 0, approved.stderr);
  const recorded = state.get(id);
  assert.equal(recorded?.user_reviewed, 1);
  assert.equal(recorded?.status, "ready_to_implement");
  const event = db
    .prepare("SELECT actor, payload FROM ticket_events WHERE ticket_id = ? AND type = 'ticket.approved'")
    .get(id);
  assert.equal(event?.actor, "reviewer-1");
  assert.equal(JSON.parse(String(event?.payload)).approved_revision_id, recorded?.approved_revision_id);

  const revise = () =>
    run("update", id, "--execution-plan", "- [ ] Revised plan", "--revision-reason", "Scope adjusted", "--json");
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
  assert.equal(state.get(id)?.status, "open");
  const rejectedQueue = run("move", id, "--status", "ready_to_implement", "--json");
  assert.notEqual(rejectedQueue.status, 0);
  assert.match(rejectedQueue.stderr, /approved plan/);
  assert.equal(run("approve", id, "--json").status, 0);
  assert.equal(state.get(id)?.status, "ready_to_implement");
  const changes = run("request-changes", id, "--comment", "Clarify the test target", "--json");
  assert.equal(changes.status, 0, changes.stderr);
  assert.equal(state.get(id)?.status, "open");
  assert.equal(state.get(id)?.user_reviewed, 0);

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
  const approvedOnHold = run("approve", id, "--json");
  assert.equal(approvedOnHold.status, 0, approvedOnHold.stderr);
  assert.equal(status.get(id)?.status, "hold");
  assert.equal(run("move", id, "--status", "ready_to_implement", "--json").status, 0);
  const started = run("start", id, "--json");
  assert.equal(started.status, 0, started.stderr);
  assert.equal(status.get(id)?.status, "in_progress");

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

test("PV-1/PV-2/PV-3: plan versions group spec and plan, link feedback once, and require a reason from v2 onward", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sdd-plan-versions-"));
  let fixtureDatabase: DatabaseSync | undefined;
  t.after(() => {
    fixtureDatabase?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const dbPath = join(directory, "versions.sqlite");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, SDD_DB: dbPath },
    });

  // PV-1: first create with spec + plan creates v1 shared by both revisions.
  const created = run(
    "create",
    "--title",
    "Versioned task",
    "--type",
    "task",
    "--specification",
    "Spec v1",
    "--execution-plan",
    "- [ ] Plan v1",
    "--json",
  );
  assert.equal(created.status, 0, created.stderr);
  const ticketId = String(JSON.parse(created.stdout).id);

  const db = new DatabaseSync(dbPath);
  fixtureDatabase = db;
  const v1 = JSON.parse(created.stdout);
  assert.equal(v1.plan_version, 1);
  assert.equal(v1.plan_history.length, 1);
  assert.equal(v1.plan_history[0].version, 1);
  assert.deepEqual(v1.plan_history[0].kinds, ["specification", "execution_plan"]);
  assert.equal(v1.pending_feedback_count, 0);

  // PV-3: v2+ without pending feedback or --revision-reason is rejected and DB stays untouched.
  const snapshotBeforeReject = {
    ticket: db.prepare("SELECT specification, execution_plan, updated_at FROM tickets WHERE id = ?").get(ticketId),
    revisions: db
      .prepare("SELECT id, kind, content FROM ticket_revisions WHERE ticket_id = ? ORDER BY id")
      .all(ticketId),
    versions: db.prepare("SELECT id, version FROM ticket_versions WHERE ticket_id = ? ORDER BY version").all(ticketId),
  };
  const rejected = run("update", ticketId, "--execution-plan", "- [ ] Plan v2 unauthorized", "--json");
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /requires a reason/i);
  assert.deepEqual(
    {
      ticket: db.prepare("SELECT specification, execution_plan, updated_at FROM tickets WHERE id = ?").get(ticketId),
      revisions: db
        .prepare("SELECT id, kind, content FROM ticket_revisions WHERE ticket_id = ? ORDER BY id")
        .all(ticketId),
      versions: db
        .prepare("SELECT id, version FROM ticket_versions WHERE ticket_id = ? ORDER BY version")
        .all(ticketId),
    },
    snapshotBeforeReject,
  );

  // PV-2: user comment becomes pending feedback and is auto-linked to v2 (spec + plan share v2).
  const commented = run(
    "comment",
    ticketId,
    "--comment",
    "Split validation into a separate step",
    "--actor",
    "user",
    "--json",
  );
  assert.equal(commented.status, 0, commented.stderr);
  const commentTicket = JSON.parse(commented.stdout);
  assert.equal(commentTicket.pending_feedback_count, 1);
  assert.equal(commentTicket.pending_feedback.length, 1);
  assert.match(commentTicket.latest_pending_feedback, /Split validation/);

  const v2Res = run(
    "update",
    ticketId,
    "--specification",
    "Spec v2",
    "--execution-plan",
    "- [ ] Validate inputs\n- [ ] Save record",
    "--json",
  );
  assert.equal(v2Res.status, 0, v2Res.stderr);
  const v2 = JSON.parse(v2Res.stdout);
  assert.equal(v2.plan_version, 2);
  assert.equal(v2.pending_feedback_count, 0);
  assert.equal(v2.latest_pending_feedback, null);
  assert.match(v2.latest_revision_reason, /Split validation/);
  assert.equal(v2.plan_history.length, 2);
  assert.deepEqual(v2.plan_history[1].kinds, ["specification", "execution_plan"]);
  assert.equal(v2.plan_history[1].reasons.length, 1);
  assert.equal(v2.plan_history[1].reasons[0].type, "ticket.user_commented");
  assert.equal(v2.plan_history[1].reasons[0].text, "Split validation into a separate step");
  // Both v2 revision rows share the exact same version_id.
  const v2Revisions = db
    .prepare("SELECT version_id FROM ticket_revisions WHERE ticket_id = ? AND version_id = ?")
    .all(ticketId, v2.plan_history[1].id);
  assert.equal(v2Revisions.length, 2);

  // PV-2/PV-3: comment is consumed; v3 without reason is rejected, v3 with --revision-reason succeeds and does not re-link comment.
  const v3Rejected = run("update", ticketId, "--execution-plan", "- [ ] Plan v3 no reason", "--json");
  assert.notEqual(v3Rejected.status, 0);
  assert.match(v3Rejected.stderr, /requires a reason/i);

  const v3Res = run(
    "update",
    ticketId,
    "--execution-plan",
    "- [ ] Plan v3 with rationale",
    "--revision-reason",
    "Exploration showed cache invalidation is also needed",
    "--json",
  );
  assert.equal(v3Res.status, 0, v3Res.stderr);
  const v3 = JSON.parse(v3Res.stdout);
  assert.equal(v3.plan_version, 3);
  assert.equal(v3.plan_history[2].reasons.length, 1);
  assert.equal(v3.plan_history[2].reasons[0].kind, "rationale");
  assert.equal(v3.plan_history[2].reasons[0].type, "agent.rationale");
  assert.match(v3.plan_history[2].reasons[0].text, /cache invalidation/);
  assert.equal(v3.plan_history[2].legacy_untracked, false);

  // Agent comment should NOT become pending feedback automatically.
  const agentComment = run("comment", ticketId, "--comment", "Internal progress note", "--actor", "agent", "--json");
  assert.equal(agentComment.status, 0, agentComment.stderr);
  assert.equal(JSON.parse(agentComment.stdout).pending_feedback_count, 0);

  // Deleting a versioned ticket leaves zero orphans and passes foreign_key_check.
  const deleted = run("delete", ticketId, "--json");
  assert.equal(deleted.status, 0, deleted.stderr);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM ticket_versions WHERE ticket_id = ?").get(ticketId)?.count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM ticket_version_reasons").get()?.count, 0);
  // ticket_events intentionally survive ticket deletion as an audit trail.
  const nonEventFkIssues = db
    .prepare("PRAGMA foreign_key_check")
    .all()
    .filter((row) => row.table !== "ticket_events");
  assert.deepEqual(nonEventFkIssues, []);
});

test("PV-4: legacy database with unversioned revisions backfills into versions and continues numbering", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sdd-legacy-versions-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dbPath = join(directory, "legacy-versions.sqlite");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, SDD_DB: dbPath },
    });

  // Bootstrap schema, then strip version tables/column to simulate a pre-versioning DB.
  assert.equal(run("list", "--json").status, 0);
  const legacy = new DatabaseSync(dbPath);
  try {
    legacy.exec(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE IF EXISTS ticket_version_reasons;
      DROP TABLE IF EXISTS ticket_versions;
      CREATE TABLE ticket_revisions_old (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      DROP TABLE ticket_revisions;
      ALTER TABLE ticket_revisions_old RENAME TO ticket_revisions;
      INSERT INTO tickets (id, title, type, status, specification, execution_plan, created_at, updated_at)
      VALUES (10, 'Legacy versioned ticket', 'task', 'open', 'Spec 2', '- [ ] Plan 2', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
      INSERT INTO ticket_revisions (ticket_id, kind, content, created_at) VALUES
        (10, 'specification', 'Spec 1', '2026-01-01T00:00:00.000Z'),
        (10, 'execution_plan', '- [ ] Plan 1', '2026-01-01T00:00:00.200Z'),
        (10, 'specification', 'Spec 2', '2026-01-02T00:00:00.000Z'),
        (10, 'execution_plan', '- [ ] Plan 2', '2026-01-02T00:00:00.000Z');
      PRAGMA foreign_keys = ON;
    `);
  } finally {
    legacy.close();
  }

  const loaded = run("get", "10", "--json");
  assert.equal(loaded.status, 0, loaded.stderr);
  const ticket = JSON.parse(loaded.stdout);
  assert.equal(ticket.plan_version, 2);
  assert.equal(ticket.plan_history.length, 2);
  assert.equal(ticket.plan_history[0].version, 1);
  assert.deepEqual(ticket.plan_history[0].kinds, ["specification", "execution_plan"]);
  assert.equal(ticket.plan_history[0].legacy_untracked, false);
  assert.equal(ticket.plan_history[1].version, 2);
  assert.deepEqual(ticket.plan_history[1].kinds, ["specification", "execution_plan"]);
  assert.equal(ticket.plan_history[1].legacy_untracked, true);

  const next = run(
    "update",
    "10",
    "--execution-plan",
    "- [ ] Plan 3",
    "--revision-reason",
    "Follow-up after backfill",
    "--json",
  );
  assert.equal(next.status, 0, next.stderr);
  const updated = JSON.parse(next.stdout);
  assert.equal(updated.plan_version, 3);
  assert.equal(updated.plan_history.length, 3);
  assert.equal(updated.plan_history[2].version, 3);

  const after = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.deepEqual(after.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    after.close();
  }
});

test("closing child tickets reconciles ancestor status and persists weighted progress for agents", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sdd-ticket-hierarchy-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "workspace.sqlite");
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args, "--json"], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, SDD_WORKSPACE: directory, SDD_DB: path },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  run("list");
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  db.exec(`
    INSERT INTO tickets (id, title, type, parent_id, status, progress_percent, created_at, updated_at)
    VALUES (1, 'Group', 'group', NULL, 'open', NULL, '2026-12-27', '2026-12-27'),
           (2, 'Feature', 'feature', 1, 'open', NULL, '2026-12-27', '2026-12-27'),
           (3, 'First leaf', 'task', 2, 'open', 20, '2026-12-27', '2026-12-27'),
           (4, 'Second leaf', 'task', 2, 'open', 40, '2026-12-27', '2026-12-27'),
           (5, 'Direct leaf', 'task', 1, 'open', 30, '2026-12-27', '2026-12-27');
  `);
  // A task converted to a feature can retain its Git candidate gate.
  db.exec("UPDATE tickets SET candidate_gate_required = 1 WHERE id = 2");
  run("progress", "3", "--percent", "80");
  assert.equal(run("get", "2").progress_percent, 60);
  assert.equal(run("get", "1").progress_percent, 50);
  run("close", "3");
  run("close", "4");
  assert.equal(run("get", "2").status, "closed");
  assert.equal(run("get", "1").status, "open");
  assert.equal(run("get", "1").progress_percent, 77);
  run("request-changes", "5", "--comment", "Keep this feedback in history");
  assert.equal(run("get", "5").pending_feedback_count, 1);
  run("close", "5");
  const closedLeaf = run("get", "5");
  assert.equal(closedLeaf.pending_feedback_count, 0);
  assert.equal(closedLeaf.user_reviewed, false);
  assert.equal(closedLeaf.pending_feedback[0].text, "Keep this feedback in history");
  const group = run("get", "1");
  assert.equal(group.status, "closed");
  assert.equal(group.user_reviewed, false);
  assert.equal(group.progress_percent, 100);
  assert.equal(group.descendant_total, 3);
  assert.equal(group.descendant_closed, 3);
  assert.equal(group.events.filter((event: { type: string }) => event.type === "ticket.auto_closed").length, 1);
  assert.equal(
    db.prepare("SELECT descendant_progress_percent FROM tickets WHERE id = 1").get()?.descendant_progress_percent,
    100,
  );
  run("move", "3", "--status", "open");
  assert.equal(run("get", "2").status, "open");
  assert.equal(run("get", "1").status, "open");
  assert.equal(run("get", "1").progress_percent, 93);
  const brief = run("brief", "3");
  assert.deepEqual(
    brief.branch_context.ancestors.map((ancestor: { progress_percent: number }) => ancestor.progress_percent),
    [90, 93],
  );
  run("close", "1");
  run("move", "5", "--status", "open");
  assert.equal(run("get", "1").status, "closed");
});

test("feature specifications and task execution plans have distinct owners", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-feature-plan-owner-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const call = (...args: string[]) =>
    spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args, "--json"], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, SDD_WORKSPACE: cwd, SDD_DB: join(cwd, "workspace.sqlite") },
    });
  const ok = (...args: string[]) => {
    const result = call(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const group = ok("create", "--type", "group", "--title", "Product");
  const parent = ["--type", "feature", "--parent-id", String(group.id), "--title", "Send alert"];
  const plan = "- [ ] Implement alert policy";
  assert.match(
    call("create", "--type", "group", "--title", "Planned group", "--execution-plan", plan).stderr,
    /task ticket/i,
    "task-only-execution-plan",
  );
  assert.match(call("update", String(group.id), "--execution-plan", plan).stderr, /task ticket/i);
  assert.notEqual(call("create", ...parent, "--execution-plan", plan).status, 0, "feature-plan-ownership");
  const feature = ok("create", ...parent, "--specification", "Deliver an alert after a failure.");
  assert.match(call("update", String(feature.id), "--execution-plan", plan).stderr, /task ticket/i);
  for (const type of ["requirement", "decision", "evidence"]) {
    const args = ["create", "--type", type, "--parent-id", String(feature.id), "--title", type];
    assert.match(call(...args, "--execution-plan", plan).stderr, /task ticket/i);
    const record = ok(...args);
    assert.match(call("update", String(record.id), "--execution-plan", plan).stderr, /task ticket/i);
  }
  const task = ok(
    "create",
    "--type",
    "task",
    "--parent-id",
    String(feature.id),
    "--title",
    "Add alert policy",
    "--execution-plan",
    plan,
  );
  assert.equal(task.parent_id, feature.id);
  assert.equal(task.execution_plan, plan);
  const standalone = ok("create", "--type", "task", "--title", "Standalone", "--execution-plan", plan);
  assert.match(call("update", String(standalone.id), "--type", "group").stderr, /task ticket/i);
  assert.equal(
    ok(
      "update",
      String(standalone.id),
      "--type",
      "group",
      "--execution-plan",
      "",
      "--revision-reason",
      "Reclassify as a capability",
    ).type,
    "group",
  );
  assert.equal(ok("get", String(feature.id)).specification, "Deliver an alert after a failure.");
});

test("feature closure waits for integrated verification", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-feature-delivery-gate-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, "workspace.sqlite");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--no-warnings=ExperimentalWarning", cli, ...args, "--json"], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, SDD_WORKSPACE: cwd, SDD_DB: path },
    });
  assert.equal(run("list").status, 0);
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  db.exec(`
    INSERT INTO tickets (id, title, type, parent_id, status, created_at, updated_at) VALUES
      (1, 'Group', 'group', NULL, 'open', datetime('now'), datetime('now')),
      (2, 'Feature', 'feature', 1, 'in_progress', datetime('now'), datetime('now')),
      (3, 'Integration', 'task', 2, 'in_review', datetime('now'), datetime('now')),
      (4, 'Module', 'task', 2, 'ready_to_deliver', datetime('now'), datetime('now')),
      (5, 'Feature evidence', 'evidence', 2, 'open', datetime('now'), datetime('now'));
    INSERT INTO ticket_events (ticket_id, type, actor, payload, created_at)
      VALUES (2, 'ticket.feature_workflow_bound', 'runtime', '{"coordinator_ticket_id":3,"task_ids":[4]}', datetime('now'));
  `);
  const early = run("close", "2");
  assert.notEqual(early.status, 0, "feature-integrated-gate");
  assert.match(early.stderr, /integration.*deliver/i);
  assert.equal(run("close", "3").status, 0);
  assert.equal(run("close", "4").status, 0);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = 2").get()?.status, "closed");
});

test("existing feature plan history survives decomposition", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-feature-plan-history-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const { openWorkspaceDatabase } = await import("../../sdd/persistence/workspace-database.ts");
  const { ensureFeatureTask, ticketWithGuidance } = await import("../../tickets/application/ticket-service.mjs");
  assert.equal(typeof ensureFeatureTask, "function", "feature-plan-history-preserved");
  const db = openWorkspaceDatabase(join(cwd, "workspace.sqlite"));
  t.after(() => db.close());
  db.exec(`
    INSERT INTO tickets (id, title, type, status, specification, execution_plan, created_at, updated_at) VALUES
      (1, 'Existing feature', 'feature', 'open', 'User can export data', '- [ ] Build export', datetime('now'), datetime('now'));
    INSERT INTO ticket_revisions (ticket_id, kind, content, created_at) VALUES
      (1, 'execution_plan', '- [ ] Build export', datetime('now'));
  `);
  const create = (key: string, title: string) => ensureFeatureTask(db, 1, key, { title }, () => {});
  const first = create("export", "Implement export");
  assert.equal(create("export", "Implement export").id, first.id);
  const feature = ticketWithGuidance(db, 1);
  assert.equal(feature.execution_plan, "- [ ] Build export");
  assert.equal(feature.revisions[0].content, "- [ ] Build export");
  const provenance = first.events.find((event) => event.type === "ticket.feature_task_created");
  assert.equal(provenance?.payload.source_plan_revision_id, feature.revisions[0].id, "feature-plan-history-preserved");
});
