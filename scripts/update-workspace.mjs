#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";

const workspaceRoot = resolve(process.cwd());
const gitPath = join(workspaceRoot, ".git");
const statePath = join(workspaceRoot, ".agent-upstream.json");
const legacyStatePaths = [
  join(workspaceRoot, ".agent-workspace-upstream.json"),
  join(workspaceRoot, ".ai-pack-upstream.json"),
];
const defaultRemoteUrl =
  "git@github.com:duongtrungnguyenrc/agent-workspace.git";
let removeTemporaryGit = false;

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
If root .git is missing, the command recreates it temporarily, rebuilds local
customizations on the recorded upstream base, updates, then removes .git again.

Options:
  --dry-run             Check the update without changing workspace files.
  --remote <name>       Git remote name (default: origin).
  --remote-url <url>    Remote URL used when .git must be recreated.
  --branch <name>       Remote branch to merge (default: main).
  --force               Let upstream win merge conflicts after confirmation.
  --keep-git            Keep .git when the updater had to recreate it.
  --skip-verify         Skip pnpm install, type-check, and build after updating.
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
    keepGit: false,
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
    else if (arg === "--keep-git") args.keepGit = true;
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

function readState() {
  const existingPath = [statePath, ...legacyStatePaths].find((path) =>
    existsSync(path),
  );
  if (!existingPath) return null;
  try {
    const state = JSON.parse(readFileSync(existingPath, "utf8"));
    return typeof state.revision === "string" ? state : null;
  } catch (error) {
    fail(`cannot read upstream state: ${error.message}`);
  }
}

function writeState(remoteUrl, branch, revision) {
  writeFileSync(
    statePath,
    `${JSON.stringify({ remote_url: remoteUrl, branch, revision, updated_at: new Date().toISOString() }, null, 2)}\n`,
  );
  for (const legacyPath of legacyStatePaths) {
    if (existsSync(legacyPath)) rmSync(legacyPath, { force: true });
  }
}

function ensureRepository() {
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

function initializeTemporaryRepository(args, state) {
  command("git", ["init", "--quiet"]);
  removeTemporaryGit = !args.keepGit;
  const remoteUrl = args.remoteUrl || state?.remote_url || defaultRemoteUrl;
  command("git", ["remote", "add", args.remote, remoteUrl]);
  return remoteUrl;
}

function ensureRemote(args, state) {
  const currentUrl = runGit(["remote", "get-url", args.remote], {
    allowFailure: true,
  });
  if (currentUrl.status === undefined) return currentUrl;
  const remoteUrl = args.remoteUrl || state?.remote_url || defaultRemoteUrl;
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

function treeEntries(revision) {
  const output = runGit(["ls-tree", "-r", "-z", revision]);
  return output
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [metadata, path] = line.split("\t");
      return { hash: metadata.split(" ")[2], path };
    });
}

function localBlobHash(path, cache) {
  if (cache.has(path)) return cache.get(path);
  const fullPath = join(workspaceRoot, path);
  if (!existsSync(fullPath)) {
    cache.set(path, null);
    return null;
  }
  const content = readFileSync(fullPath);
  const header = Buffer.from(`blob ${content.length}\0`);
  const hash = createHash("sha1").update(header).update(content).digest("hex");
  cache.set(path, hash);
  return hash;
}

function inferBaseRevision(upstream, force) {
  const revisions = runGit([
    "rev-list",
    "--first-parent",
    "--max-count=250",
    upstream,
  ])
    .split("\n")
    .filter(Boolean);
  const localHashes = new Map();
  const ignoredStateNames = new Set([
    ".agent-upstream.json",
    ".agent-workspace-upstream.json",
    ".ai-pack-upstream.json",
  ]);
  const candidates = revisions
    .map((revision, index) => {
      let matches = 0;
      let mismatches = 0;
      for (const entry of treeEntries(revision)) {
        if (ignoredStateNames.has(entry.path)) continue;
        if (localBlobHash(entry.path, localHashes) === entry.hash) matches += 1;
        else mismatches += 1;
      }
      return {
        revision,
        index,
        matches,
        mismatches,
        score: matches - mismatches * 4,
      };
    })
    .sort(
      (left, right) =>
        right.score - left.score ||
        right.matches - left.matches ||
        left.index - right.index,
    );

  const best = candidates[0];
  if (!best) fail("upstream history is empty");
  if (!force && (best.matches < 5 || best.matches <= best.mismatches)) {
    fail(
      "cannot confidently infer the installed upstream revision from local files",
    );
  }
  const confidence =
    best.matches >= 5 && best.matches > best.mismatches
      ? "inferred"
      : "force-selected low-confidence";
  console.log(
    `[workspace-update] ${confidence} installed revision ${best.revision.slice(0, 12)} from ${best.matches} matching file(s), ${best.mismatches} customized or missing`,
  );
  return best.revision;
}

function captureLocalWorkspace(baseRevision, branch = "workspace-local") {
  runGit(["rev-parse", "--verify", `${baseRevision}^{commit}`]);
  runGit(["read-tree", baseRevision]);
  runGit([
    "add",
    "--all",
    "--",
    ".",
    ":(exclude).agent-upstream.json",
    ":(exclude).agent-workspace-upstream.json",
    ":(exclude).ai-pack-upstream.json",
  ]);
  const localSkills = join(workspaceRoot, ".agents", "skills");
  if (existsSync(localSkills))
    runGit(["add", "--force", "--", ".agents/skills"]);
  const tree = runGit(["write-tree"]);
  const identity = {
    GIT_AUTHOR_NAME: "Workspace Updater",
    GIT_AUTHOR_EMAIL: "workspace-updater@local",
    GIT_COMMITTER_NAME: "Workspace Updater",
    GIT_COMMITTER_EMAIL: "workspace-updater@local",
  };
  const commit = runGit(
    [
      "commit-tree",
      tree,
      "-p",
      baseRevision,
      "-m",
      "chore: preserve local workspace customizations",
    ],
    { env: identity },
  );
  runGit(["update-ref", `refs/heads/${branch}`, commit]);
  runGit(["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
  console.log(
    `[workspace-update] reconstructed local customizations on ${baseRevision.slice(0, 12)}`,
  );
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
    `[workspace-update] FORCE will apply ${upstream} and prefer upstream content for merge conflicts.`,
  );
  console.error(
    "[workspace-update] Local-only files and skills are kept, but conflicting customizations will be replaced.",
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

function resolveForceConflicts() {
  const paths = runGit(["diff", "--name-only", "--diff-filter=U", "-z"], {
    allowFailure: true,
  });
  if (typeof paths !== "string" || !paths) return;
  for (const path of paths.split("\0").filter(Boolean)) {
    const stages = runGit(["ls-files", "-u", "--", path]);
    if (stages.split("\n").some((line) => /^\d+ [0-9a-f]+ 3\t/.test(line)))
      runGit(["checkout", "--theirs", "--", path]);
    else runGit(["rm", "--force", "--", path]);
  }
  runGit(["add", "--all", "--", "."]);
}

function restoreStash(stash) {
  if (!stash) return true;
  const result = runGit(["stash", "pop", "--index", stash.ref], {
    allowFailure: true,
  });
  if (result.status === undefined) return true;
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
  if (args.force) mergeArgs.push("-X", "theirs");
  mergeArgs.push(upstream);
  const merge = runGit(mergeArgs, { allowFailure: true });
  if (merge.status !== undefined) {
    if (args.force) {
      resolveForceConflicts();
      forceResolved = true;
    } else {
      runGit(["merge", "--abort"], { allowFailure: true });
      restoreStash(stash);
      fail(`merge failed; restored ${originalHead.slice(0, 12)}`);
    }
  }
  const unresolved = runGit(["diff", "--name-only", "--diff-filter=U"]);
  if (unresolved) {
    runGit(["merge", "--abort"], { allowFailure: true });
    restoreStash(stash);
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
  if (!restoreStash(stash))
    fail(
      "update merged, but restoring uncommitted customizations has conflicts",
    );
  return { changed: true, branch };
}

function verifyWorkspace() {
  command("pnpm", ["install", "--frozen-lockfile"]);
  command("pnpm", ["vk:check"]);
  command("pnpm", ["vk:build"]);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return usage();

  const state = readState();
  args.branch ||= state?.branch || "main";
  const hadGit = existsSync(gitPath);
  let localBranch = "workspace-local";
  let hasHead = false;
  let remoteUrl;
  if (hadGit) {
    localBranch = ensureRepository();
    hasHead =
      runGit(["rev-parse", "--verify", "HEAD"], { allowFailure: true })
        .status === undefined;
    remoteUrl = ensureRemote(args, state);
  } else {
    remoteUrl = initializeTemporaryRepository(args, state);
  }

  const upstream = fetchUpstream(args);
  if (!hasHead) {
    const baseRevision =
      state?.revision || inferBaseRevision(upstream, args.force);
    captureLocalWorkspace(baseRevision, localBranch);
  }

  const result = await updateExistingRepository(upstream, args);
  const upstreamRevision = runGit(["rev-parse", upstream]);
  if (args.dryRun) {
    console.log(
      `[workspace-update] dry run complete; ${result.changed ? "update is ready" : "workspace is current"}; no workspace files changed`,
    );
    return;
  }

  writeState(remoteUrl, args.branch, upstreamRevision);
  if (args.verify && result.changed) verifyWorkspace();
  const preservation = args.force
    ? "local-only skills and files are preserved; upstream won conflicting files"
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
} finally {
  if (removeTemporaryGit && existsSync(gitPath)) {
    rmSync(gitPath, { recursive: true, force: true });
    console.log("[workspace-update] removed the temporary root .git directory");
  }
}
