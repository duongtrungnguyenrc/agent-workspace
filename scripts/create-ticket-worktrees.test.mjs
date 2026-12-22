import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("ticket worktrees preflight a batch, pin commits and reuse existing checked-out branches", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-ticket-worktrees-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, ".gitignore"), "projects/*\nplugins/*\n");
  writeFileSync(
    join(root, "sdd-workspace.json"),
    JSON.stringify({ baseBranch: "main", sources: ["projects", "plugins"] }),
  );

  function git(cwd, ...args) {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }

  git(root, "init", "-q");
  for (const [source, project] of [
    ["projects", "backend"],
    ["plugins", "apps/web"],
  ]) {
    const repo = join(root, source, project);
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(
      repo,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    );
  }

  function run(ticket, branch, ...args) {
    return spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("./create-ticket-worktrees.mjs", import.meta.url)),
        "--ticket",
        ticket,
        "--branch",
        branch,
        ...args,
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, SDD_WORKSPACE: root },
      },
    );
  }

  const backend = join(root, "projects/backend");
  const trees = join(root, "projects/.worktrees");
  const base = git(backend, "rev-parse", "HEAD");
  git(
    backend,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "later",
  );
  const rejected = run("SDD-42", "feat/sdd-42", "--source-branch", "main", "projects/backend", "plugins/apps");
  assert.equal(rejected.status, 1);
  assert.equal(existsSync(trees), false);

  git(backend, "branch", "feat/sdd-42", base);
  const pinned = run("SDD-42", "feat/sdd-42", "--source-branch", "main", "--source-commit", base, "projects/backend");
  assert.equal(pinned.status, 0, pinned.stderr);
  const destination = join(trees, "SDD-42/backend");
  assert.equal(git(destination, "rev-parse", "HEAD"), base);
  assert.equal(git(destination, "branch", "--show-current"), "feat/sdd-42");
  writeFileSync(join(destination, "local.txt"), "preserve this edit\n");
  const repeated = run("SDD-42", "feat/sdd-42", "--source-commit", base, "projects/backend");
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(git(destination, "status", "--short"), "?? local.txt");

  const conflict = run("SDD-43", "feat/sdd-42", "--source-commit", base, "projects/backend");
  assert.equal(conflict.status, 1);
  assert.equal(existsSync(join(trees, "SDD-43")), false);
  const batch = run("SDD-44", "feat/sdd-44", "--source-branch", "main", "projects/backend", "plugins/apps/web");
  assert.equal(batch.status, 0, batch.stderr);
  for (const [source, project] of [
    ["projects", "backend"],
    ["plugins", "apps/web"],
  ]) {
    const original = join(root, source, project);
    const tree = join(root, source, ".worktrees", "SDD-44", project);
    assert.equal(git(original, "branch", "--show-current"), "main");
    assert.equal(git(tree, "branch", "--show-current"), "feat/sdd-44");
    assert.equal(git(tree, "rev-parse", "HEAD"), git(original, "rev-parse", "HEAD"));
  }
});
