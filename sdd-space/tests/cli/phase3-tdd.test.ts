import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";
import { recordTddToolProgress } from "../../sdd/runtime/phases/phase3-tdd.mjs";
import { openWorkflowRun, appendWorkflowArtifact } from "../../sdd/persistence/workflow-run-repository.ts";
import { prepareTicketGitWorktree } from "../../sdd/filesystem/git-delivery.ts";
import { loadWorkspaceConfig } from "../../workspace/engine-config.ts";
import {
  executeParallelTdd,
  integrateParallelTdd,
  prepareParallelTdd,
} from "../../sdd/runtime/phases/parallel-tdd.mjs";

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

function scopedFixture(
  t: import("node:test").TestContext,
  parallelGroup?: string,
  dependencies?: string[][],
  overlappingScope?: { index: number; owner: number },
) {
  const root = mkdtempSync(join(tmpdir(), "sdd-scoped-steps-"));
  const db = openWorkspaceDatabase(join(root, "workspace.sqlite"));
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const source = "source/jobs";
  const projects = ["packages/protocol", "services/jobs", "clients/admin", "bin/cli", "plugins/alerts", "apps/console"];
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd: join(root, cwd), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  for (const project of projects) {
    mkdirSync(join(root, source, project), { recursive: true });
    writeFileSync(join(root, source, project, "value.mjs"), "export const value = 0;\n");
  }
  copyFileSync(new URL("../fixtures/tdd-node-reporter.mjs", import.meta.url), join(root, source, "reporter.mjs"));
  git(source, "init", "-q");
  git(source, "config", "user.name", "Test");
  git(source, "config", "user.email", "test@example.org");
  git(source, "config", "commit.gpgSign", "false");
  git(source, "add", ".");
  git(source, "commit", "-qm", "base");
  const base = git(source, "rev-parse", "HEAD");
  const layout = { projects };
  writeFileSync(
    join(root, "sdd.workspace.json"),
    JSON.stringify({
      version: 1,
      sources: [source],
      approvals: { local_review: true, pr_review: true, sdd_review: true },
    }),
  );
  db.exec(
    "INSERT INTO tickets (title, type, status, approved_revision_id, created_at, updated_at) VALUES ('Scoped', 'task', 'in_progress', 15, datetime('now'), datetime('now'))",
  );
  const run = openWorkflowRun(db, loadWorkspaceConfig(root).config_revision);
  db.prepare("UPDATE workflow_runs SET phase = 'tdd', ticket_id = 1 WHERE id = ?").run(run.id);
  const worktree = prepareTicketGitWorktree(root, source, 1, run.id, base);
  const steps = projects.map((project, index) => ({
    step_id: "P" + (index + 1),
    title: "Implement " + project,
    project,
    write_scope: [index === overlappingScope?.index ? projects[overlappingScope.owner] : project],
    acceptance_ids: ["AC-1"],
    rule_ids: ["CON-001"],
    parallel_group: parallelGroup ?? null,
    depends_on: dependencies?.[index] ?? (parallelGroup || index === 0 ? [] : ["P1"]),
    provides: index === 0 ? ["CT-1"] : [],
    consumes: index === 0 ? [] : ["CT-1"],
    native_tdd: {
      criterionId: "AC-1",
      testId: "status is ready",
      expectedRedAssertion: "status-ready",
      command: [process.execPath, "--test", "--test-reporter=./reporter.mjs", project + "/status.test.mjs"],
      testFiles: ["reporter.mjs", project + "/status.test.mjs"],
    },
  }));
  appendWorkflowArtifact(db, run.id, "sdd", "spec_artifact", {
    plan_revision_id: 15,
    subprojects: layout,
    plan_steps: steps,
    worktree: { ...worktree, base_commit: base },
  });
  const input = { run_id: run.id, expected_revision: 1 };
  const prepare = () => prepareParallelTdd(db, input, root);
  const execute = () => executeParallelTdd(db, input, root);
  const integrate = (step_id: string, commit: string, snapshots?: { red: string; green: string }) =>
    integrateParallelTdd(db, { ...input, step_id, commit, snapshots }, root);
  const develop = (task: { checkout: string; step: { project: string } }) => {
    const {
      checkout,
      step: { project },
    } = task;
    writeFileSync(
      join(root, checkout, project, "status.test.mjs"),
      `import {test} from "node:test";
import assert from "node:assert/strict";
import {value} from "./value.mjs";
test("status is ready", () => assert.equal(value, 1, "status-ready"));
`,
    );
    git(checkout, "add", ".");
    git(checkout, "commit", "-qm", "Test expected status");
    const red = git(checkout, "rev-parse", "HEAD");
    writeFileSync(join(root, checkout, project, "value.mjs"), "export const value = 1;\n");
    git(checkout, "commit", "-qam", "Set expected status");
    const green = git(checkout, "rev-parse", "HEAD");
    return { red, green };
  };
  return { root, worktree, projects, git, prepare, execute, integrate, develop };
}

test("a singleton verified prerequisite unlocks independent consumers", async (t) => {
  const fixture = scopedFixture(t);
  const initial = fixture.prepare().tasks;
  assert.deepEqual(
    initial.map((task) => task.step.step_id),
    ["P1"],
    "singleton-task-assigned",
  );
  const provider = initial[0];
  const snapshots = fixture.develop(provider);
  await fixture.integrate("P1", snapshots.green, snapshots);
  const consumers = fixture.prepare().tasks;
  assert.deepEqual(
    consumers.map((task) => task.step.project),
    fixture.projects.slice(1),
  );
  assert.equal(new Set(consumers.map((task) => task.checkout)).size, consumers.length);
  for (const consumer of consumers) {
    assert.equal(
      readFileSync(join(fixture.root, consumer.checkout, "packages/protocol/value.mjs"), "utf8"),
      "export const value = 1;\n",
    );
  }
});

test("sequential fallback uses the same child assignment and gate", async (t) => {
  const fixture = scopedFixture(t);
  const fallback = await fixture.execute();
  assert.equal(fallback.mode, "sequential");
  assert.deepEqual(
    fallback.tasks?.map((task) => task.step.step_id),
    ["P1"],
    "sequential-scoped-task",
  );
  assert.deepEqual(fallback.tasks, fixture.prepare().tasks);
});

test("a ready scoped child starts while an unrelated child remains in flight", async (t) => {
  const fixture = scopedFixture(t, undefined, [[], [], ["P1"], ["P1"], ["P2"], ["P2"]], { index: 3, owner: 1 });
  const [first, second] = fixture.prepare().tasks;
  assert.equal(first.step.step_id, "P1");
  assert.equal(second.step.step_id, "P2");
  const provider = fixture.develop(first);
  const receipt = await fixture.integrate("P1", provider.green, provider);
  const available = fixture.prepare().tasks;
  assert.deepEqual(
    available.map(({ step }) => step.step_id),
    ["P2", "P3"],
    "rolling-scoped-dispatch",
  );
  assert.deepEqual(available[0], second);
  assert.equal(available[1].base_commit, receipt.integrated_commit);
  const consumer = fixture.develop(available[1]);
  await fixture.integrate("P3", consumer.green, consumer);
  assert.deepEqual(
    fixture.prepare().tasks.map(({ step }) => step.step_id),
    ["P2"],
  );
});

test("scoped integration rejects missing or stale native evidence", async (t) => {
  const fixture = scopedFixture(t, "wave");
  const [task] = fixture.prepare().tasks;
  const snapshots = fixture.develop(task);
  const missing = await Promise.resolve()
    .then(() => fixture.integrate("P1", snapshots.green))
    .then(
      () => "",
      (error: Error) => error.message,
    );
  assert.match(missing, /evidence|snapshots/, "child-evidence-required");
  await assert.rejects(
    async () => fixture.integrate("P1", snapshots.green, { red: snapshots.green, green: snapshots.green }),
    /Red/,
  );
  await fixture.integrate("P1", snapshots.green, snapshots);
});

test("scoped integration rejects out-of-scope commits and recovers after a retry", async (t) => {
  const fixture = scopedFixture(t, "wave");
  const [task] = fixture.prepare().tasks;
  const snapshots = fixture.develop(task);
  writeFileSync(join(fixture.root, task.checkout, "clients/admin/value.mjs"), "export const value = 2;\n");
  fixture.git(task.checkout, "commit", "-qam", "Outside project");
  const outside = fixture.git(task.checkout, "rev-parse", "HEAD");
  await assert.rejects(async () => fixture.integrate("P1", outside, snapshots), /outside.*scope/i);
  fixture.git(task.checkout, "revert", "--no-edit", "HEAD");
  const retry = fixture.git(task.checkout, "rev-parse", "HEAD");
  const receipt = await fixture.integrate("P1", retry, snapshots);
  assert.ok(receipt.evidence_id, "scoped-child-retry");
  assert.deepEqual(await fixture.integrate("P1", retry), receipt);
});
