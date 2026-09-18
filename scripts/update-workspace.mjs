#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";

const workspaceRoot = resolve(process.cwd());
const gitPath = join(workspaceRoot, ".git");

class UpdateError extends Error {}

function fail(message) {
  throw new UpdateError(message);
}

function runGit(args, options = {}) {
  try {
    return execFileSync("git", args, {
      cwd: workspaceRoot,
      encoding: "utf8",
      env: { ...process.env, ...options.env },
      maxBuffer: 50 * 1024 * 1024,
      stdio: options.stdio || ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    if (options.allowFailure)
      return {
        status: error.status,
        stdout: String(error.stdout || "").trim(),
        stderr: String(error.stderr || "").trim(),
      };
    fail(
      error.stderr
        ? String(error.stderr).trim()
        : `git ${args.join(" ")} failed`,
    );
  }
}

function command(name, args) {
  console.log(`[workspace-update] running ${name} ${args.join(" ")}`);
  const result = spawnSync(name, args, {
    cwd: workspaceRoot,
    stdio: "inherit",
  });
  if (result.error) fail(`${name} failed to start: ${result.error.message}`);
  if (result.status !== 0)
    fail(`${name} ${args.join(" ")} failed with exit code ${result.status}`);
}

function usage() {
  console.log(`Usage: pnpm workspace:update [options]

Fetch and merge the latest workspace version into the current repository root.
The workspace must retain its root .git directory. By default the updater fetches
from origin, which should point to the public distribution repository.

Options:
  --dry-run             Check the update without changing workspace files.
  --remote <name>       Git remote name (default: origin).
  --remote-url <url>    Set the selected remote to this public repository URL.
  --branch <name>       Remote branch to merge (default: main).
  --force               Let upstream win merge conflicts after confirmation.
  --skip-verify         Skip production install and artifact checks after updating.
  --help                Show this help.
`);
}

function parseArgs(argv) {
  const args = {
    dryRun: false,
    remote: "origin",
    remoteUrl: null,
    branch: null,
    force: false,
    verify: true,
  };
  const values = new Map([
    ["--remote", "remote"],
    ["--remote-url", "remoteUrl"],
    ["--branch", "branch"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--force") args.force = true;
    else if (arg === "--skip-verify") args.verify = false;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (values.has(arg)) {
      const value = argv[index + 1];
      if (!value) fail(`${arg} requires a value`);
      args[values.get(arg)] = value;
      index += 1;
    } else fail(`unknown option: ${arg}`);
  }
  return args;
}

function ensureRepository() {
  if (!existsSync(gitPath))
    fail(
      "the workspace root .git directory is required; clone the public repository again instead of removing Git metadata",
    );
  const root = runGit(["rev-parse", "--show-toplevel"]);
  if (resolve(root) !== workspaceRoot)
    fail(`the Git root must be the workspace root: ${workspaceRoot}`);
  const branch = runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], {
    allowFailure: true,
  });
  if (branch.status !== undefined)
    fail(
      "cannot update a detached HEAD; switch to a customization branch first",
    );
  const mergeHead = runGit(["rev-parse", "-q", "--verify", "MERGE_HEAD"], {
    allowFailure: true,
  });
  if (mergeHead.status === undefined)
    fail("a merge is already in progress; finish or abort it first");
  return branch;
}

function ensureRemote(args) {
  const currentUrl = runGit(["remote", "get-url", args.remote], {
    allowFailure: true,
  });
  if (currentUrl.status === undefined) {
    if (args.remoteUrl && args.remoteUrl !== currentUrl) {
      command("git", ["remote", "set-url", args.remote, args.remoteUrl]);
      return args.remoteUrl;
    }
    return currentUrl;
  }
  const remoteUrl = args.remoteUrl;
  if (!remoteUrl)
    fail(
      `Git remote ${args.remote} is missing; add it with the public repository URL or pass --remote-url <url>`,
    );
  command("git", ["remote", "add", args.remote, remoteUrl]);
  return remoteUrl;
}

function fetchUpstream(args) {
  const upstream = `${args.remote}/${args.branch}`;
  console.log(`[workspace-update] fetching ${upstream}`);
  command("git", ["fetch", "--prune", args.remote, args.branch]);
  runGit(["rev-parse", "--verify", `${upstream}^{commit}`]);
  return upstream;
}

function mergePreflight(upstream) {
  const result = runGit(["merge-tree", "--write-tree", "HEAD", upstream], {
    allowFailure: true,
  });
  return result.status === undefined
    ? null
    : [result.stdout, result.stderr].filter(Boolean).join("\n");
}

async function confirmForce(upstream, detail, args) {
  if (!args.force)
    fail(
      `upstream conflicts with local customizations; no workspace files changed${detail ? `:\n${detail}` : ""}`,
    );
  if (args.dryRun) return;
  console.error(
    `[workspace-update] FORCE will apply default-managed files from ${upstream}.`,
  );
  console.error(
    "[workspace-update] User-only files, skills, and workflows will be preserved.",
  );
  if (!process.stdin.isTTY)
    fail("--force requires an interactive terminal confirmation");
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  const answer = await prompt.question("Type APPLY to continue: ");
  prompt.close();
  if (answer.trim() !== "APPLY")
    fail("force update cancelled; no workspace files changed");
}

function revisionHasPath(revision, path) {
  return (
    runGit(["cat-file", "-e", `${revision}:${path}`], { allowFailure: true })
      .status === undefined
  );
}

function isDefaultManaged(path, baseRevision, upstream) {
  return revisionHasPath(baseRevision, path) || revisionHasPath(upstream, path);
}

function resolveForceConflicts(baseRevision, upstream, source) {
  const paths = runGit(["diff", "--name-only", "--diff-filter=U", "-z"], {
    allowFailure: true,
  });
  if (typeof paths !== "string" || !paths) return 0;
  let resolved = 0;
  for (const path of paths.split("\0").filter(Boolean)) {
    const stages = runGit(["ls-files", "-u", "--", path]);
    const managed = isDefaultManaged(path, baseRevision, upstream);
    const side =
      source === "merge"
        ? managed
          ? "theirs"
          : "ours"
        : managed
          ? "ours"
          : "theirs";
    const stage = side === "ours" ? 2 : 3;
    if (
      stages
        .split("\n")
        .some((line) => new RegExp(`^\\d+ [0-9a-f]+ ${stage}\\t`).test(line))
    ) {
      runGit(["checkout", `--${side}`, "--", path]);
      runGit(["add", "--", path]);
    } else runGit(["rm", "--force", "--", path]);
    resolved += 1;
  }
  return resolved;
}

function restoreStash(stash, args, baseRevision, upstream) {
  if (!stash) return true;
  const result = runGit(["stash", "pop", "--index", stash.ref], {
    allowFailure: true,
  });
  if (result.status === undefined) return true;
  if (args.force) {
    const resolved = resolveForceConflicts(baseRevision, upstream, "stash");
    const unresolved = runGit(["diff", "--name-only", "--diff-filter=U"]);
    if (resolved > 0 && !unresolved) {
      runGit(["stash", "drop", stash.ref]);
      console.log(
        "[workspace-update] restored user-only customizations; default-managed conflicts kept the public version",
      );
      return true;
    }
  }
  console.error(result.stdout || result.stderr);
  console.error(
    `[workspace-update] uncommitted customizations need manual conflict resolution; backup stash: ${stash.oid}`,
  );
  return false;
}

async function updateExistingRepository(upstream, args) {
  if (
    runGit(["merge-base", "--is-ancestor", upstream, "HEAD"], {
      allowFailure: true,
    }).status === undefined
  ) {
    return { changed: false, branch: runGit(["branch", "--show-current"]) };
  }

  const conflictDetail = mergePreflight(upstream);
  if (args.force || conflictDetail)
    await confirmForce(upstream, conflictDetail, args);
  const incomingCount = runGit(["rev-list", "--count", `HEAD..${upstream}`]);
  const branch = runGit(["branch", "--show-current"]);
  console.log(
    `[workspace-update] ${incomingCount} upstream commit(s) can be merged into ${branch}`,
  );
  const summary = runGit(["diff", "--stat", `HEAD...${upstream}`]);
  if (summary) console.log(summary);
  if (args.dryRun) return { changed: true, branch };

  const baseRevision = runGit(["merge-base", "HEAD", upstream]);

  const dirty = Boolean(
    runGit(["status", "--porcelain=v1", "--untracked-files=all"]),
  );
  let stash = null;
  if (dirty) {
    runGit([
      "stash",
      "push",
      "--include-untracked",
      "--message",
      `workspace-update:${new Date().toISOString()}`,
    ]);
    stash = { ref: "stash@{0}", oid: runGit(["rev-parse", "refs/stash"]) };
    console.log(
      `[workspace-update] saved uncommitted customizations in stash ${stash.oid.slice(0, 12)}`,
    );
  }

  const originalHead = runGit(["rev-parse", "HEAD"]);
  let forceResolved = false;
  const mergeArgs = ["merge", "--no-edit"];
  mergeArgs.push(upstream);
  const merge = runGit(mergeArgs, { allowFailure: true });
  if (merge.status !== undefined) {
    if (args.force) {
      const resolved = resolveForceConflicts(baseRevision, upstream, "merge");
      if (resolved === 0) {
        runGit(["merge", "--abort"], { allowFailure: true });
        restoreStash(stash, args, baseRevision, upstream);
        fail(`merge failed without resolvable file conflicts: ${merge.stderr}`);
      }
      forceResolved = true;
    } else {
      runGit(["merge", "--abort"], { allowFailure: true });
      restoreStash(stash, args, baseRevision, upstream);
      fail(`merge failed; restored ${originalHead.slice(0, 12)}`);
    }
  }
  const unresolved = runGit(["diff", "--name-only", "--diff-filter=U"]);
  if (unresolved) {
    runGit(["merge", "--abort"], { allowFailure: true });
    restoreStash(stash, args, baseRevision, upstream);
    fail(
      `force merge left unresolved paths; restored ${originalHead.slice(0, 12)}`,
    );
  }
  if (forceResolved)
    runGit([
      "-c",
      "user.name=Workspace Updater",
      "-c",
      "user.email=workspace-updater@local",
      "commit",
      "--no-edit",
    ]);
  if (!restoreStash(stash, args, baseRevision, upstream))
    fail(
      "update merged, but restoring uncommitted customizations has conflicts",
    );
  return { changed: true, branch };
}

function verifyWorkspace() {
  const compiledCli = join(workspaceRoot, "cli", "vibe-kanban.mjs");
  const compiledUi = join(workspaceRoot, "assets", "dist", "index.html");
  if (existsSync(compiledCli) && existsSync(compiledUi)) {
    command("pnpm", [
      "install",
      "--frozen-lockfile",
      "--prod",
      "--ignore-workspace",
    ]);
    command("node", ["--check", compiledCli]);
    return;
  }

  if (existsSync(join(workspaceRoot, "vibe-kanban", "package.json"))) {
    command("pnpm", ["install", "--frozen-lockfile"]);
    command("pnpm", ["vk:check"]);
    command("pnpm", ["vk:build"]);
    return;
  }

  fail(
    "the workspace is incomplete: expected either a compiled public distribution or the source workspace",
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return usage();

  args.branch ||= "main";
  ensureRepository();
  if (
    runGit(["rev-parse", "--verify", "HEAD"], { allowFailure: true }).status !==
    undefined
  )
    fail(
      "the workspace repository has no commits; clone the public repository again",
    );
  ensureRemote(args);

  const upstream = fetchUpstream(args);
  const result = await updateExistingRepository(upstream, args);
  if (args.dryRun) {
    console.log(
      `[workspace-update] dry run complete; ${result.changed ? "update is ready" : "workspace is current"}; no workspace files changed`,
    );
    return;
  }

  if (args.verify && result.changed) verifyWorkspace();
  const preservation = args.force
    ? "public defaults were updated; user-only files, skills, and workflows were preserved"
    : "local skills and customizations are preserved";
  console.log(
    `[workspace-update] ${result.changed ? `updated ${result.branch} from ${upstream}` : `already contains the latest ${upstream}`}; ${preservation}`,
  );
}

try {
  await main();
} catch (error) {
  console.error(
    `[workspace-update] ${error instanceof Error ? error.message : error}`,
  );
  process.exitCode = 1;
}
