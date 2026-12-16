import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { z } from "zod";
import { verificationBinding } from "../contracts/artifacts.ts";
import { gitWorktree, type GitWorktree } from "../contracts/git-worktree.ts";

const revision = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

function repository(workspaceRoot: string, repositoryPath: string) {
  const workspace = realpathSync(workspaceRoot);
  if (isAbsolute(repositoryPath))
    throw new Error("Repository path must be workspace relative");
  const directory = realpathSync(resolve(workspace, repositoryPath));
  const inside = relative(workspace, directory);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error("Repository escapes the local workspace");
  }
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "--no-optional-locks",
        "--no-replace-objects",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd: directory,
        env: { ...environment, GIT_TERMINAL_PROMPT: "0" },
        timeout: 5_000,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  if (
    realpathSync(
      git("rev-parse", "--show-toplevel")
        .toString()
        .replace(/\r?\n$/, ""),
    ) !== directory
  ) {
    throw new Error("Configured directory is not the Git worktree root");
  }
  return git;
}

export function gitWorkspaceIdentity(workspaceRoot: string) {
  return createHash("sha256").update(realpathSync(workspaceRoot)).digest("hex");
}

function isolatedPath(workspaceRoot: string, binding: GitWorktree) {
  const workspace = realpathSync(workspaceRoot);
  const identity = gitWorkspaceIdentity(workspace);
  if (identity !== binding.workspaceHash)
    throw new Error(
      "The approved worktree is bound to a different local workspace",
    );
  const key = identity.slice(0, 16);
  const parent = join(
    dirname(workspace),
    `.${basename(workspace)}-sdd-worktrees-${key}`,
  );
  const target = join(parent, binding.branch.slice("sdd/".length));
  return { parent, target };
}

function matchingWorktree(
  git: ReturnType<typeof repository>,
  target: string,
  branch: string,
) {
  // With -z the blank record delimiter is an empty field, even for paths containing spaces.
  const records = git("worktree", "list", "--porcelain", "-z")
    .toString()
    .split("\0\0");
  return records.some((record) => {
    const fields = record.split("\0");
    return (
      fields[0] === `worktree ${target}` &&
      fields.includes(`branch refs/heads/${branch}`)
    );
  });
}

export function inspectGitWorktree(
  workspace: string,
  repositoryPath: string,
  plan: GitWorktree,
) {
  const binding = gitWorktree.parse(plan);
  const git = repository(workspace, repositoryPath);
  const { target } = isolatedPath(workspace, binding);
  if (
    realpathSync(target) !== target ||
    !matchingWorktree(git, target, binding.branch)
  )
    throw new Error(
      "The approved Git worktree is unavailable or its branch changed",
    );
  const checkout = repository(target, ".");
  const common = (command: ReturnType<typeof repository>) =>
    realpathSync(
      command("rev-parse", "--path-format=absolute", "--git-common-dir")
        .toString()
        .trim(),
    );
  if (
    common(checkout) !== common(git) ||
    checkout("symbolic-ref", "--quiet", "HEAD").toString().trim() !==
      `refs/heads/${binding.branch}`
  )
    throw new Error(
      "The approved Git worktree no longer belongs to the pinned repository and branch",
    );
  const head = headOf(checkout);
  checkout("merge-base", "--is-ancestor", binding.baseCommit, head);
  return { path: target, commit: head };
}

export function prepareGitWorktree(
  workspace: string,
  repositoryPath: string,
  plan: GitWorktree,
) {
  const binding = gitWorktree.parse(plan);
  if (readCleanGitHead(workspace, repositoryPath) !== binding.baseCommit)
    throw new Error("The source worktree changed before preparation");
  const git = repository(workspace, repositoryPath);
  const { parent, target } = isolatedPath(workspace, binding);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== parent)
    throw new Error(
      "The worktree directory resolves outside its expected location",
    );
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (!existing) {
    git(
      "worktree",
      "add",
      "--no-track",
      "-b",
      binding.branch,
      target,
      binding.baseCommit,
    );
  } else if (
    !existing.isDirectory() ||
    readCleanGitHead(target, ".") !== binding.baseCommit
  ) {
    throw new Error("The proposed worktree directory contains existing work");
  }
  const created = inspectGitWorktree(workspace, repositoryPath, binding);
  if (created.commit !== binding.baseCommit)
    throw new Error(
      "The prepared worktree does not match the approved base commit",
    );
  return created;
}

export function readGitHead(workspace: string, repositoryPath: string) {
  return headOf(repository(workspace, repositoryPath));
}

function headOf(git: ReturnType<typeof repository>) {
  return revision.parse(
    git("rev-parse", "--verify", "HEAD^{commit}").toString().trim(),
  );
}

function statusOf(git: ReturnType<typeof repository>) {
  return git(
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=none",
  );
}

export function readCleanGitHead(workspace: string, repositoryPath: string) {
  const git = repository(workspace, repositoryPath);
  const head = headOf(git);
  if (statusOf(git).length || headOf(git) !== head)
    throw new Error(
      "The Git worktree is dirty or changed while reading its HEAD",
    );
  return head;
}

export function readGitBranch(workspace: string, repositoryPath: string) {
  const name = repository(workspace, repositoryPath)(
    "rev-parse",
    "--abbrev-ref",
    "HEAD",
  )
    .toString()
    .trim();
  return name === "HEAD" ? null : name;
}

export function readExecutionHead(
  workspace: string,
  repositoryPath: string,
  prepared?: GitWorktree,
) {
  if (!prepared) return readCleanGitHead(workspace, repositoryPath);
  const checkout = inspectGitWorktree(workspace, repositoryPath, prepared);
  const head = readCleanGitHead(checkout.path, ".");
  if (head !== checkout.commit)
    throw new Error("The prepared worktree changed while checking its HEAD");
  return head;
}

export function readGitDeliveryState(
  workspace: string,
  repositoryPath: string,
  baseCommit: string,
  checkPaths?: (paths: readonly string[]) => void,
) {
  const base = revision.parse(baseCommit);
  const git = repository(workspace, repositoryPath);
  const head = headOf(git);
  if (statusOf(git).length)
    throw new Error("Delivery requires a clean Git worktree");
  if (
    git("rev-parse", "--verify", `${base}^{commit}`).toString().trim() !== base
  ) {
    throw new Error("The base must identify the exact Git commit");
  }
  git("merge-base", "--is-ancestor", base, head);
  const diff = git(
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--no-color",
    "--no-relative",
    "--binary",
    "--full-index",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--diff-algorithm=myers",
    "--no-indent-heuristic",
    "-U3",
    "--submodule=short",
    base,
    head,
    "--",
  );
  const changed =
    checkPaths &&
    new TextDecoder("utf-8", { fatal: true })
      .decode(
        git(
          "diff",
          "--name-only",
          "--no-ext-diff",
          "--no-textconv",
          "-z",
          "--no-renames",
          "--no-relative",
          base,
          head,
          "--",
        ),
      )
      .split("\0")
      .slice(0, -1);
  if (
    git("rev-parse", "--verify", "HEAD^{commit}").toString().trim() !== head ||
    statusOf(git).length
  ) {
    throw new Error("Git worktree changed while reading delivery evidence");
  }
  if (changed) checkPaths?.(changed);
  return {
    baseCommit: base,
    commit: head,
    diffHash: createHash("sha256").update(diff).digest("hex"),
  };
}

export function verifyGitDelivery(
  workspace: string,
  repositoryPath: string,
  input: z.input<typeof verificationBinding>,
  checkPaths?: (paths: readonly string[]) => void,
) {
  const evidence = verificationBinding.parse(input);
  if (!evidence.baseCommit)
    throw new Error("Git delivery requires a verified base commit");
  let paths: readonly string[] = [];
  const observed = readGitDeliveryState(
    workspace,
    repositoryPath,
    evidence.baseCommit,
    checkPaths &&
      ((changed) => {
        paths = changed;
      }),
  );
  if (
    observed.commit !== evidence.commit ||
    observed.diffHash !== evidence.diffHash
  ) {
    throw new Error(
      "Git commit or diff does not match the verification receipt",
    );
  }
  checkPaths?.(paths);
  return observed;
}
