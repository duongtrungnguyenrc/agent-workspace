import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("the GitHub adapter pushes the pinned Git commit and reconciles a merged PR on retry", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sdd-github-delivery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, "remote.git");
  const bin = join(root, "bin");
  const providerState = join(root, "provider.json");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const path = process.env.SDD_TEST_PROVIDER;
const [verb, action, ...args] = process.argv.slice(2);
if (verb !== "pr" || args.at(-1) !== "test/inventory") process.exit(10);
const pr = existsSync(path) ? JSON.parse(readFileSync(path)) : null;
let result;
switch (action) {
  case "list": result = pr ? [pr] : []; break;
  case "create":
    if (pr) process.exit(11);
    result = { number: 1, url: "https://example.test/test/inventory/pull/1", state: "OPEN",
      headRefOid: process.env.SDD_TEST_HEAD, baseRefName: "main" };
    writeFileSync(path, JSON.stringify(result));
    console.log(result.url);
    process.exit(0);
  case "view": result = pr; break;
  case "merge":
    if (pr?.state !== "OPEN" || args[args.indexOf("--match-head-commit") + 1] !== pr.headRefOid) process.exit(12);
    result = { ...pr, state: "MERGED", mergeCommit: { oid: pr.headRefOid } };
    writeFileSync(path, JSON.stringify(result));
    break;
  default: process.exit(13);
}
console.log(JSON.stringify(result));`,
    { mode: 0o700 },
  );
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", ...args],
      { cwd: root, encoding: "utf8" },
    ).trim();
  git("init", "--bare", bare);
  git("init", "-b", "main");
  writeFileSync(join(root, "inventory.js"), "export const capacity = 3;\n");
  git("add", "inventory.js");
  git("commit", "-m", "Inventory capacity");
  git("remote", "add", "origin", bare);
  const commit = git("rev-parse", "HEAD");
  const branch = "sdd-1-" + "b".repeat(64);
  const adapter = fileURLToPath(new URL("../../sdd/interfaces/delivery/github.mjs", import.meta.url));
  const call = (operation: string, pull_request?: object) =>
    JSON.parse(
      execFileSync(process.execPath, [adapter, "test/inventory", "main", "origin"], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: bin + delimiter + process.env.PATH,
          SDD_TEST_PROVIDER: providerState,
          SDD_TEST_HEAD: commit,
        },
        input: JSON.stringify({
          operation,
          pull_request,
          commit,
          branch,
          ticket_id: 1,
          title: "Inventory",
          run_id: "run",
        }),
      }),
    );
  const published = call("ensure_pr");
  assert.equal(published.head, commit);
  assert.equal(git("--git-dir", bare, "rev-parse", "refs/heads/" + branch), commit);
  assert.deepEqual(call("ensure_pr"), published);
  const merged = call("merge_pr", published);
  assert.equal(merged.state, "merged");
  assert.equal(merged.merge_commit, commit);
  assert.deepEqual(call("merge_pr", published), merged);
  assert.equal(JSON.parse(readFileSync(providerState, "utf8")).state, "MERGED");
});
