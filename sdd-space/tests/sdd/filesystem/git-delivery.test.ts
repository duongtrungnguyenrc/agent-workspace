import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { test } from "node:test";
import { runNextWorkflowStep, type WorkflowExecutor } from "../../../sdd/application/workflow-worker.ts";
import {
  gitWorkspaceIdentity,
  inspectGitWorktree,
  prepareGitWorktree,
  readGitDeliveryState,
  verifyGitDelivery,
} from "../../../sdd/filesystem/git-delivery.ts";

test("delivery verification fails on changed commit, diff, and dirty repository", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-delivery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const worktree = join(root, "project");
  mkdirSync(worktree);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd: worktree, stdio: ["ignore", "pipe", "pipe"] },
    )
      .toString()
      .trim();
  git("init", "-q");
  const file = join(worktree, "code.txt");
  writeFileSync(file, "base\n");
  git("add", "--", "code.txt");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(file, "revised\n");
  git("commit", "-qam", "revision");
  const pin = { id: "context", revision: 1, contentHash: "a".repeat(64) };
  const observed = readGitDeliveryState(root, "project", base);
  const binding = {
    ...observed,
    repository: "main",
    environment: "local",
    contextBundle: pin,
  };
  let deliveredPaths: readonly string[] = [];
  assert.deepEqual(
    verifyGitDelivery(root, "project", binding, (paths) => {
      deliveredPaths = paths;
    }),
    observed,
  );
  assert.deepEqual(deliveredPaths, ["code.txt"]);
  assert.throws(
    () =>
      verifyGitDelivery(root, "project", binding, () => {
        throw new Error("Policy denied a changed path");
      }),
    /Policy denied/,
  );
  assert.throws(
    () =>
      verifyGitDelivery(root, "project", {
        ...binding,
        diffHash: "b".repeat(64),
      }),
    /does not match/,
  );
  assert.throws(() => verifyGitDelivery(root, worktree, binding), /workspace relative/);

  const effect = {
    capability: "deliver",
    idempotencyKey: "once",
    sessionId: "session",
    bundle: pin,
    executable: pin,
    verificationBinding: binding,
    verificationEvidence: "receipt",
  };
  let invocations = 0;
  const executors = new Map<string, WorkflowExecutor>([
    [
      "git",
      {
        mode: "effect",
        execute: () => {
          invocations++;
          return { kind: "success" };
        },
      },
    ],
  ]);
  const work = {
    run: { id: "run", ordinal: 1, configuration: pin },
    leaseId: "lease",
    leaseUntil: "2100-01-01T00:00:00.000Z",
    action: "git",
    inputs: {},
    consumed: {},
    effect,
  };
  const complete = (command: { result: unknown }) => command.result;
  const operations = {
    claim: () => work,
    authorizeEffect: () => effect,
    complete,
    verifyDelivery: () => {
      verifyGitDelivery(root, "project", binding);
    },
  };
  const options = { now: () => Date.parse("2099-12-31T23:59:00Z") };
  assert.deepEqual(await runNextWorkflowStep(operations, executors, options), {
    kind: "success",
  });
  assert.equal(invocations, 1);
  writeFileSync(join(worktree, "untracked.txt"), "dirty");
  assert.throws(() => verifyGitDelivery(root, "project", binding), /clean Git worktree/);
  assert.deepEqual(await runNextWorkflowStep(operations, executors, options), {
    kind: "failure",
    code: "effect_authorization_failed",
  });
  assert.equal(invocations, 1);
  rmSync(join(worktree, "untracked.txt"));
  git("commit", "--allow-empty", "-qm", "new head");
  assert.throws(() => verifyGitDelivery(root, "project", binding), /does not match/);
});

test("approved worktree identity handles spaces and rejects a changed branch", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd git "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  git(workspace, "init", "-q");
  writeFileSync(join(workspace, "code.txt"), "base");
  git(workspace, "add", ".");
  git(workspace, "commit", "-qm", "base");
  const pin = { id: "revision", revision: 1, contentHash: "a".repeat(64) };
  const plan = {
    repository: "main",
    projectId: "project",
    runId: "run",
    configuration: pin,
    context: pin,
    executable: pin,
    workspaceHash: gitWorkspaceIdentity(workspace),
    baseCommit: git(workspace, "rev-parse", "HEAD"),
    branch: "sdd/" + "b".repeat(64),
  };
  const checkout = prepareGitWorktree(workspace, ".", plan);
  assert.deepEqual(inspectGitWorktree(workspace, ".", plan), checkout);
  assert.equal(relative(realpathSync.native(root), dirname(dirname(checkout.path))), "");
  assert.equal(git(checkout.path, "branch", "--show-current"), plan.branch);
  git(checkout.path, "switch", "--detach");
  assert.throws(() => inspectGitWorktree(workspace, ".", plan), /unavailable or its branch changed/);
});
