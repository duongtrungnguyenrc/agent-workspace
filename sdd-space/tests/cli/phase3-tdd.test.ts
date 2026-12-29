import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";
import { recordTddToolProgress } from "../../sdd/runtime/phases/phase3-tdd.mjs";

test("Phase 3 TDD exit requires Red, Green and Refactor evidence", async () => {
  const { createTddReport, assertTddExit } = await import("../../sdd/runtime/phases/phase3-tdd.mjs");
  const report = createTddReport("run-3", [{ step_id: "P1", red: true, green: true, refactor: true, passed: true }]);
  assert.equal(report.kind, "tdd_report");
  assertTddExit(report);
  assert.throws(
    () =>
      assertTddExit(
        createTddReport("run-3", [{ step_id: "P1", red: true, green: false, refactor: false, passed: false }]),
      ),
    /blocked/,
  );
});

test("TDD tool progress is persisted once per tool call", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-tdd-progress-"));
  const db = openWorkspaceDatabase(join(workspace, "workspace.sqlite"), () => false);
  try {
    db.prepare(
      "INSERT INTO tickets (title, type, status, created_at, updated_at) VALUES (?, 'task', 'in_progress', datetime('now'), datetime('now'))",
    ).run("TDD task");
    assert.equal(recordTddToolProgress(db, 1, "run-3", "P1", "call-1", { passed: true }), true);
    assert.equal(recordTddToolProgress(db, 1, "run-3", "P1", "call-1", { passed: true }), false);
    assert.equal(
      db.prepare("SELECT count(*) AS total FROM ticket_events WHERE type = 'ticket.tdd_progress'").get().total,
      1,
    );
  } finally {
    db.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("parallel steps receive isolated worktrees and integrate only their declared files", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, writeFileSync, readFileSync } = await import("node:fs");
  const { loadWorkspaceConfig } = await import("../../workspace/engine-config.ts");
  const { openWorkflowRun, appendWorkflowArtifact } = await import("../../sdd/persistence/workflow-run-repository.ts");
  const { prepareTicketGitWorktree } = await import("../../sdd/filesystem/git-delivery.ts");
  const parallel = await import("../../sdd/runtime/phases/parallel-tdd.mjs").catch(() => null);
  assert.ok(parallel, "subagent-worktree-isolation-missing");
  const root = mkdtempSync(join(tmpdir(), "sdd-parallel-"));
  const db = openWorkspaceDatabase(join(root, "workspace.sqlite"));
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "source", "engine"), { recursive: true });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", ...args],
      { cwd: join(root, cwd), encoding: "utf8" },
    ).trim();
  const source = "source/engine";
  git(source, "init", "-q");
  git(source, "config", "user.name", "Test");
  git(source, "config", "user.email", "test@example.org");
  git(source, "config", "commit.gpgSign", "false");
  const marker = join(root, "workers");
  mkdirSync(marker);
  writeFileSync(
    join(root, "worker.mjs"),
    `import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
const { step, scope } = JSON.parse(readFileSync(0, "utf8"));
const mark = ${JSON.stringify(marker)};
writeFileSync(join(mark, step.step_id), "started");
for (let i = 0; i < 50 && !existsSync(join(mark, step.step_id === "A" ? "B" : "A")); i++)
  await setTimeout(100);
if (!existsSync(join(mark, step.step_id === "A" ? "B" : "A"))) process.exit(1);
writeFileSync(scope[0], step.step_id === "A" ? "new one" : "new two");
execFileSync("git", ["commit", "-qam", step.title]);
console.log(JSON.stringify({ commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() }));
`,
  );
  writeFileSync(
    join(root, "sdd.workspace.json"),
    JSON.stringify({
      version: 1,
      sources: [source],
      approvals: { local_review: true, pr_review: true, sdd_review: true },
      parallel: { command: [process.execPath, join(root, "worker.mjs")] },
    }),
  );
  writeFileSync(join(root, source, "a.ts"), "one");
  writeFileSync(join(root, source, "b.ts"), "two");
  git(source, "add", ".");
  git(source, "commit", "-qm", "Base");
  const base = git(source, "rev-parse", "HEAD");
  db.prepare(
    "INSERT INTO tickets (title, type, status, created_at, updated_at) VALUES ('Parallel', 'task', 'in_progress', datetime('now'), datetime('now'))",
  ).run();
  const run = openWorkflowRun(db, loadWorkspaceConfig(root).config_revision);
  db.prepare("UPDATE workflow_runs SET phase = 'tdd', ticket_id = 1 WHERE id = ?").run(run.id);
  const worktree = prepareTicketGitWorktree(root, source, 1, run.id, base);
  const plan_steps = [
    {
      step_id: "A",
      title: "Edit A",
      write_scope: ["a.ts"],
      depends_on: [],
      parallel_group: "build",
      acceptance_ids: [],
    },
    {
      step_id: "B",
      title: "Edit B",
      write_scope: ["b.ts"],
      depends_on: [],
      parallel_group: "build",
      acceptance_ids: [],
    },
  ];
  appendWorkflowArtifact(db, run.id, "sdd", "spec_artifact", {
    plan_steps,
    worktree: { ...worktree, base_commit: base },
  });
  const prepare = () => parallel.prepareParallelTdd(db, { run_id: run.id, expected_revision: 1 }, root);
  const [a, b] = prepare().tasks;
  assert.notEqual(a.checkout, b.checkout);
  assert.deepEqual(a.scope, ["a.ts"]);
  assert.equal(a.step.step_id, "A");
  assert.deepEqual(prepare().tasks, [a, b]);
  writeFileSync(join(root, a.checkout, "b.ts"), "wrong");
  git(a.checkout, "commit", "-qam", "Outside scope");
  const integrate = (id: string, childCommit: string) =>
    parallel.integrateParallelTdd(db, { run_id: run.id, expected_revision: 1, step_id: id, commit: childCommit }, root);
  assert.throws(() => integrate("A", git(a.checkout, "rev-parse", "HEAD")), /outside.*scope/i);
  git(a.checkout, "reset", "--hard", base);
  assert.equal(typeof parallel.executeParallelTdd, "function", "parallel-launcher-missing");
  const results = await parallel.executeParallelTdd(db, { run_id: run.id, expected_revision: 1 }, root);
  assert.deepEqual(
    results.results.map((result) => result.status),
    ["integrated", "integrated"],
  );
  const first = git(a.checkout, "rev-parse", "HEAD");
  assert.deepEqual(integrate("A", first), integrate("A", first));
  assert.equal(readFileSync(join(root, worktree.checkout, "a.ts"), "utf8"), "new one");
  assert.equal(readFileSync(join(root, worktree.checkout, "b.ts"), "utf8"), "new two");
  assert.equal(prepare().tasks.length, 0);
});
