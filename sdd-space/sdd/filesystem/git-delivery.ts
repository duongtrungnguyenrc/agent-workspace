import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import { evaluateDeliveryPaths } from "../application/managed-policy.ts";
import { verificationBinding } from "../contracts/artifacts.ts";
import { gitWorktree, type GitWorktree } from "../contracts/git-worktree.ts";
import { gitCommitCandidate, type GitCommitCandidate } from "../contracts/git-commit.ts";
import type { revisionRef } from "../contracts/v0.ts";

const revision = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

function repository(workspaceRoot: string, repositoryPath: string, commitTime?: string) {
  const workspace = realpathSync(workspaceRoot);
  if (isAbsolute(repositoryPath)) throw new Error("Repository path must be workspace relative");
  const directory = realpathSync(resolve(workspace, repositoryPath));
  const inside = relative(workspace, directory);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error("Repository escapes the local workspace");
  }
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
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
        env: {
          ...environment,
          GIT_TERMINAL_PROMPT: "0",
          ...(commitTime && {
            GIT_AUTHOR_DATE: commitTime,
            GIT_COMMITTER_DATE: commitTime,
          }),
        },
        timeout: 5_000,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  const gitRoot = git("rev-parse", "--show-toplevel")
    .toString()
    .replace(/\r?\n$/, "");
  if (relative(realpathSync.native(directory), realpathSync.native(gitRoot)) !== "") {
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
    throw new Error("The approved worktree is bound to a different local workspace");
  const key = identity.slice(0, 16);
  const parent = join(realpathSync.native(dirname(workspace)), `.${basename(workspace)}-sdd-worktrees-${key}`);
  const target = join(parent, binding.branch.slice("sdd/".length));
  return { parent, target };
}

function matchingWorktree(git: ReturnType<typeof repository>, target: string, branch: string | null) {
  // With -z the blank record delimiter is an empty field, even for paths containing spaces.
  const records = git("worktree", "list", "--porcelain", "-z").toString().split("\0\0");
  return records.some((record) => {
    const [location, ...fields] = record.split("\0");
    if (!location.startsWith("worktree ") || !fields.includes(branch ? `branch refs/heads/${branch}` : "detached"))
      return false;
    const path = location.slice("worktree ".length);
    if (!isAbsolute(path)) return false;
    try {
      return relative(realpathSync.native(target), realpathSync.native(path)) === "";
    } catch {
      return false;
    }
  });
}

function commonDirectory(command: ReturnType<typeof repository>) {
  return realpathSync.native(command("rev-parse", "--path-format=absolute", "--git-common-dir").toString().trim());
}

export function inspectGitWorktree(workspace: string, repositoryPath: string, plan: GitWorktree) {
  const binding = gitWorktree.parse(plan);
  const git = repository(workspace, repositoryPath);
  const { target } = isolatedPath(workspace, binding);
  if (relative(target, realpathSync.native(target)) !== "" || !matchingWorktree(git, target, binding.branch))
    throw new Error("The approved Git worktree is unavailable or its branch changed");
  const checkout = repository(target, ".");
  if (
    relative(commonDirectory(checkout), commonDirectory(git)) !== "" ||
    checkout("symbolic-ref", "--quiet", "HEAD").toString().trim() !== `refs/heads/${binding.branch}`
  )
    throw new Error("The approved Git worktree no longer belongs to the pinned repository and branch");
  const head = headOf(checkout);
  checkout("merge-base", "--is-ancestor", binding.baseCommit, head);
  return { path: target, commit: head };
}

export function prepareGitWorktree(workspace: string, repositoryPath: string, plan: GitWorktree) {
  const binding = gitWorktree.parse(plan);
  if (readCleanGitHead(workspace, repositoryPath) !== binding.baseCommit)
    throw new Error("The source worktree changed before preparation");
  const git = repository(workspace, repositoryPath);
  const { parent, target } = isolatedPath(workspace, binding);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (relative(parent, realpathSync.native(parent)) !== "")
    throw new Error("The worktree directory resolves outside its expected location");
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (!existing) {
    git("worktree", "add", "--no-track", "-b", binding.branch, target, binding.baseCommit);
  } else if (!existing.isDirectory() || readCleanGitHead(target, ".") !== binding.baseCommit) {
    throw new Error("The proposed worktree directory contains existing work");
  }
  const created = inspectGitWorktree(workspace, repositoryPath, binding);
  if (created.commit !== binding.baseCommit)
    throw new Error("The prepared worktree does not match the approved base commit");
  return created;
}

export function readGitHead(workspace: string, repositoryPath: string) {
  return headOf(repository(workspace, repositoryPath));
}

export function gitRepositoryRoot(workspace: string, directory: string) {
  const root = realpathSync.native(workspace);
  const target = realpathSync.native(resolve(root, directory));
  const path = realpathSync.native(
    execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: target,
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 5000,
    }).trim(),
  );
  const inside = relative(root, path);
  if (isAbsolute(inside) || inside === ".." || inside.startsWith(".." + sep))
    throw new Error("Git root is outside the workspace");
  return inside.split(sep).join("/") || ".";
}

export function inConfiguredSource(sources: string[], path: string) {
  return (
    !isAbsolute(path) &&
    !path.split(/[\\/]/).some((part) => !part || part === "." || part === "..") &&
    sources.some((source) => path === source || path.startsWith(source + "/"))
  );
}

const projectManifests = new Set([
  "package.json",
  "deno.json",
  "deno.jsonc",
  "pyproject.toml",
  "setup.py",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "composer.json",
  "mix.exs",
  "Gemfile",
  "CMakeLists.txt",
]);

export function discoverTrackedProjects(
  workspace: string,
  checkout: string,
  head: string,
  declared = new Map<string, string[]>(),
) {
  const git = repository(workspace, checkout);
  const tree = git("ls-tree", "-rz", "--full-tree", revision.parse(head)).toString().split("\0").filter(Boolean);
  const gitlinks: string[] = [];
  const tracked = new Set<string>();
  const evidence = new Map<string, string[]>();
  for (const record of tree) {
    const tab = record.indexOf("\t");
    const [mode] = record.slice(0, tab).split(" ");
    const file = record.slice(tab + 1);
    if (mode === "160000") gitlinks.push(file);
    if (mode !== "100644" && mode !== "100755") continue;
    tracked.add(file);
    const name = file.split("/").at(-1) ?? "";
    const project = file.slice(0, Math.max(0, file.length - name.length - 1));
    if (project && (projectManifests.has(name) || /\.(?:csproj|fsproj)$/.test(name)))
      evidence.set(project, [...(evidence.get(project) ?? []), file]);
  }
  for (const [project, paths] of declared) {
    if (paths.length && paths.every((path) => path.startsWith(project + "/") && tracked.has(path)))
      evidence.set(project, [...new Set([...(evidence.get(project) ?? []), ...paths])].sort());
  }
  const projects = [...evidence.keys()].sort();
  return {
    projects,
    evidence: Object.fromEntries(projects.map((project) => [project, evidence.get(project)])),
    gitlinks,
  };
}

export function readTrackedGitFile(workspace: string, checkout: string, commit: string, path: string) {
  const ref = revision.parse(commit);
  const git = repository(workspace, checkout);
  const entry = git("ls-tree", "-z", ref, "--", path).toString();
  if (!/^100(?:644|755) blob [0-9a-f]+\t/.test(entry) || !entry.endsWith("\t" + path + "\0"))
    throw new Error(`Expected a tracked file at ${path}`);
  return git("show", `${ref}:${path}`);
}

export function prepareTicketGitWorktree(
  workspaceRoot: string,
  repositoryPath: string,
  ticketId: number,
  runId: string,
  baseCommit: string,
  child?: { stepId: string; sourceBase: string },
) {
  const workspace = realpathSync.native(workspaceRoot);
  const base = revision.parse(baseCommit);
  if (!Number.isSafeInteger(ticketId) || ticketId < 1 || !/^[a-f0-9-]{36}$/.test(runId))
    throw new Error("Invalid ticket worktree identity");
  const git = repository(workspace, repositoryPath);
  const scope = `SDD-${ticketId}`;
  const suffix = repositoryPath.startsWith("source/") ? repositoryPath.slice(7) : repositoryPath;
  const parent = repositoryPath.startsWith("source/") ? "source/.worktrees" : ".sdd-space/worktrees";
  if (suffix !== "." && suffix.split("/").some((part) => !part || [".", "..", ".git", ".worktrees"].includes(part)))
    throw new Error("Invalid source checkout for ticket worktree");
  const childKey = child && createHash("sha256").update(child.stepId).digest("hex").slice(0, 16);
  const checkout = join(
    parent,
    scope,
    ...(childKey ? ["steps", childKey] : []),
    suffix === "." ? "_workspace" : suffix,
  );
  const target = resolve(workspace, checkout);
  const key = createHash("sha256")
    .update(JSON.stringify(child ? [runId, repositoryPath, base, child.stepId] : [runId, repositoryPath, base]))
    .digest("hex");
  const branch = `sdd-${ticketId}-${key}`;
  if (readCleanGitHead(workspace, repositoryPath) !== (child?.sourceBase ?? base))
    throw new Error("The planned source checkout changed");
  let directory = workspace;
  for (const part of relative(workspace, dirname(target)).split(sep)) {
    directory = join(directory, part);
    const entry = lstatSync(directory, { throwIfNoEntry: false });
    if (!entry) mkdirSync(directory, { mode: 0o700 });
    else if (!entry.isDirectory()) throw new Error("Ticket worktree path contains a symlink or a file");
  }
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (!existing) git("worktree", "add", "--no-track", "-b", branch, "--", target, base);
  else if (!existing.isDirectory()) throw new Error("Ticket worktree destination is occupied");
  if (!matchingWorktree(git, target, branch))
    throw new Error("Ticket worktree belongs to another branch or repository");
  const worktree = repository(workspace, checkout);
  if (commonDirectory(worktree) !== commonDirectory(git) || readCleanGitHead(workspace, checkout) !== base)
    throw new Error("Ticket worktree no longer matches the planned source");
  return { path: target, checkout: checkout.split(sep).join("/"), repository: repositoryPath, branch, commit: base };
}

type TicketWorktreeBinding = { repository: string; checkout: string; branch: string; base_commit: string };

export function inspectTicketGitWorktree(workspace: string, binding: TicketWorktreeBinding) {
  const original = repository(workspace, binding.repository);
  const checkout = repository(workspace, binding.checkout);
  const target = resolve(workspace, binding.checkout);
  if (!matchingWorktree(original, target, binding.branch) || commonDirectory(original) !== commonDirectory(checkout))
    throw new Error("The ticket worktree identity changed");
  checkout("merge-base", "--is-ancestor", revision.parse(binding.base_commit), headOf(checkout));
}

export function readTicketWorktreeCandidate(
  workspace: string,
  binding: TicketWorktreeBinding,
  checkPaths?: (paths: readonly string[]) => void,
) {
  inspectTicketGitWorktree(workspace, binding);
  return readGitDeliveryState(workspace, binding.checkout, binding.base_commit, checkPaths).commit;
}

export function checkChildWriteScope(paths: readonly string[], scope: string[]) {
  if (!paths.length || paths.some((path) => !scope.some((root) => path === root || path.startsWith(root + "/"))))
    throw new Error("Child diff is empty or outside its write scope");
}

export function recoverScopedMerge(
  workspace: string,
  binding: TicketWorktreeBinding,
  commit: string,
  previous: string,
  child: string,
  scope: string[],
) {
  const git = repository(workspace, binding.checkout);
  const parents = git("rev-list", "--parents", "-n", "1", revision.parse(commit)).toString().trim();
  if (parents !== `${commit} ${previous} ${child}`) return false;
  const state = readGitDeliveryState(workspace, binding.checkout, previous, (paths) =>
    checkChildWriteScope(paths, scope),
  );
  return (
    state.commit === commit &&
    git("diff", "--name-only", child, commit, "--", ...scope.map((path) => `:(literal)${path}`)).length === 0
  );
}

export async function withTicketSnapshots<T>(
  workspace: string,
  binding: TicketWorktreeBinding,
  snapshots: { red: string; green: string },
  scope: string[],
  action: (paths: { red: string; green: string }) => Promise<T>,
) {
  inspectTicketGitWorktree(workspace, binding);
  const git = repository(workspace, binding.repository);
  const directory = mkdtempSync(join(tmpdir(), "sdd-tdd-snapshots-"));
  const paths = { red: join(directory, "red"), green: join(directory, "green") };
  const prepared = [];
  try {
    for (const phase of ["red", "green"] as const) {
      const commit = revision.parse(snapshots[phase]);
      git("merge-base", "--is-ancestor", binding.base_commit, commit);
      git("worktree", "add", "--detach", "--", paths[phase], commit);
      prepared.push(paths[phase]);
      readGitDeliveryState(paths[phase], ".", binding.base_commit, (changed) => checkChildWriteScope(changed, scope));
    }
    return await action(paths);
  } finally {
    for (const path of prepared.reverse()) git("worktree", "remove", "--force", "--", path);
    rmSync(directory, { recursive: true, force: true });
  }
}

export function integrateTicketGitWorktree(
  workspace: string,
  parent: { repository: string; checkout: string; branch: string; base_commit: string },
  child: { repository: string; checkout: string; branch: string; base_commit: string },
  expected: string,
  scope: string[],
) {
  const parentCommit = readTicketWorktreeCandidate(workspace, parent);
  const childCommit = readTicketWorktreeCandidate(workspace, child, (paths) => checkChildWriteScope(paths, scope));
  if (childCommit !== expected || parent.repository !== child.repository)
    throw new Error("Child checkout does not match the submitted Git commit");
  const checkout = repository(workspace, parent.checkout);
  checkout("merge-base", "--is-ancestor", child.base_commit, parentCommit);
  try {
    checkout("-c", "commit.gpgSign=false", "merge", "--no-edit", "--no-ff", childCommit);
  } catch {
    try {
      checkout("merge", "--abort");
    } catch {
      // Some merge failures happen before Git opens a merge.
    }
    throw new Error("Child integration failed. Resolve the parent worktree before retrying.");
  }
  return readTicketWorktreeCandidate(workspace, parent);
}

export function removeTicketGitWorktree(
  workspace: string,
  binding: { repository: string; checkout: string; branch: string; base_commit: string },
  expected: string,
) {
  const target = resolve(workspace, binding.checkout);
  if (!lstatSync(target, { throwIfNoEntry: false })) return;
  if (readTicketWorktreeCandidate(workspace, binding) !== expected)
    throw new Error("The ticket worktree changed since delivery");
  repository(workspace, binding.repository)("worktree", "remove", "--", target);
}

function headOf(git: ReturnType<typeof repository>) {
  return revision.parse(git("rev-parse", "--verify", "HEAD^{commit}").toString().trim());
}

function statusOf(git: ReturnType<typeof repository>) {
  return git("status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none")
    .toString()
    .split("\0")
    .filter((entry) => entry && entry !== "?? sdd.workspace.json");
}

export function readCleanGitHead(workspace: string, repositoryPath: string) {
  const git = repository(workspace, repositoryPath);
  const head = headOf(git);
  if (statusOf(git).length || headOf(git) !== head)
    throw new Error("The Git worktree is dirty or changed while reading its HEAD");
  return head;
}

export function readGitBranch(workspace: string, repositoryPath: string) {
  const name = repository(workspace, repositoryPath)("rev-parse", "--abbrev-ref", "HEAD").toString().trim();
  return name === "HEAD" ? null : name;
}

export function readExecutionHead(workspace: string, repositoryPath: string, prepared?: GitWorktree) {
  if (!prepared) return readCleanGitHead(workspace, repositoryPath);
  const checkout = inspectGitWorktree(workspace, repositoryPath, prepared);
  const head = readCleanGitHead(checkout.path, ".");
  if (head !== checkout.commit) throw new Error("The prepared worktree changed while checking its HEAD");
  return head;
}

function commitDiff(git: ReturnType<typeof repository>, base: string, head: string, includePaths: boolean) {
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
    includePaths &&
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
  return {
    diffHash: createHash("sha256").update(diff).digest("hex"),
    paths: changed || [],
  };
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
  if (statusOf(git).length) throw new Error("Delivery requires a clean Git worktree");
  if (git("rev-parse", "--verify", `${base}^{commit}`).toString().trim() !== base) {
    throw new Error("The base must identify the exact Git commit");
  }
  git("merge-base", "--is-ancestor", base, head);
  const diff = commitDiff(git, base, head, !!checkPaths);
  if (git("rev-parse", "--verify", "HEAD^{commit}").toString().trim() !== head || statusOf(git).length) {
    throw new Error("Git worktree changed while reading delivery evidence");
  }
  checkPaths?.(diff.paths);
  return {
    baseCommit: base,
    commit: head,
    diffHash: diff.diffHash,
  };
}

export function verifyGitDelivery(
  workspace: string,
  repositoryPath: string,
  input: z.input<typeof verificationBinding>,
  checkPaths?: (paths: readonly string[]) => void,
) {
  const evidence = verificationBinding.parse(input);
  if (!evidence.baseCommit) throw new Error("Git delivery requires a verified base commit");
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
  if (observed.commit !== evidence.commit || observed.diffHash !== evidence.diffHash) {
    throw new Error("Git commit or diff does not match the verification receipt");
  }
  checkPaths?.(paths);
  return observed;
}

function stagedTree(git: ReturnType<typeof repository>) {
  try {
    git("diff", "--quiet", "--no-ext-diff", "--ignore-submodules=none", "--");
  } catch {
    throw new Error("Stage the intended changes and resolve any unstaged changes before preparing a commit");
  }
  if (git("ls-files", "--others", "--exclude-standard", "-z").length || git("ls-files", "--unmerged", "-z").length)
    throw new Error("The worktree has untracked files or unresolved changes");
  return revision.parse(git("write-tree").toString().trim());
}

function candidatePath(workspace: string, candidate: GitCommitCandidate) {
  const { parent, target } = isolatedPath(workspace, candidate.worktree);
  return { parent, path: `${target}-candidate-${candidate.commit}` };
}

export function inspectCommitCandidate(workspace: string, repositoryPath: string, input: GitCommitCandidate) {
  const candidate = gitCommitCandidate.parse(input);
  const { path } = candidatePath(workspace, candidate);
  const source = repository(workspace, repositoryPath);
  const git = repository(path, ".");
  if (
    relative(path, realpathSync.native(path)) !== "" ||
    !matchingWorktree(source, path, null) ||
    relative(commonDirectory(git), commonDirectory(source)) !== "" ||
    readGitBranch(path, ".") !== null ||
    readCleanGitHead(path, ".") !== candidate.commit ||
    git("rev-list", "--parents", "-n", "1", candidate.commit).toString().trim() !==
      `${candidate.commit} ${candidate.worktree.baseCommit}` ||
    git("rev-parse", `${candidate.commit}^{tree}`).toString().trim() !== candidate.tree
  )
    throw new Error("The prepared candidate checkout no longer matches its pinned commit and tree");
  let paths: readonly string[] = [];
  const observed = readGitDeliveryState(path, ".", candidate.worktree.baseCommit, (changed) => {
    paths = changed;
  });
  if (
    observed.diffHash !== candidate.diffHash ||
    [...paths].sort().join("\0") !== [...candidate.paths].sort().join("\0")
  )
    throw new Error("The candidate diff no longer matches the prepared commit");
  return { path, commit: candidate.commit };
}

export function prepareCommitCandidate(
  workspace: string,
  repositoryPath: string,
  worktree: GitWorktree,
  message: string,
  workItem: z.output<typeof revisionRef>,
  createdAt: string,
) {
  const checkout = inspectGitWorktree(workspace, repositoryPath, worktree);
  if (checkout.commit !== worktree.baseCommit)
    throw new Error("Managed commit preparation starts at the approved worktree base");
  const git = repository(checkout.path, ".", createdAt);
  const tree = stagedTree(git);
  if (tree === git("rev-parse", "HEAD^{tree}").toString().trim())
    throw new Error("There are no staged changes to commit");
  const { diffHash, paths } = commitDiff(git, worktree.baseCommit, tree, true);
  if (
    !paths.length ||
    paths.length > 500 ||
    paths.some((path) => redactSensitiveValue(path) !== path) ||
    evaluateDeliveryPaths(paths).outcome !== "allow"
  )
    throw new Error("The staged changes exceed managed Git path limits");
  const pin = (ref: z.output<typeof revisionRef>) => `${ref.id}@${ref.revision} ${ref.contentHash}`;
  const commitMessage = [
    message,
    "",
    `SDD-Work-Item: ${pin(workItem)}`,
    `SDD-ExecutableTicket: ${pin(worktree.executable)}`,
    `SDD-Context: ${pin(worktree.context)}`,
    `SDD-Diff-SHA256: ${diffHash}`,
  ].join("\n");
  const commit = revision.parse(
    git("commit-tree", tree, "-p", worktree.baseCommit, "-m", commitMessage).toString().trim(),
  );
  const candidate = gitCommitCandidate.parse({
    worktree,
    message,
    commit,
    tree,
    diffHash,
    paths: paths.sort(),
  });
  const { parent, path } = candidatePath(workspace, candidate);
  if (relative(parent, realpathSync.native(parent)) !== "")
    throw new Error("The candidate checkout directory does not match the prepared workspace");
  if (!lstatSync(path, { throwIfNoEntry: false })) git("worktree", "add", "--detach", path, commit);
  inspectCommitCandidate(workspace, repositoryPath, candidate);
  if (stagedTree(git) !== tree || headOf(git) !== worktree.baseCommit)
    throw new Error("The staged implementation changed during commit preparation");
  return candidate;
}

export function finalizeCommitCandidate(workspace: string, repositoryPath: string, candidate: GitCommitCandidate) {
  inspectCommitCandidate(workspace, repositoryPath, candidate);
  const checkout = inspectGitWorktree(workspace, repositoryPath, candidate.worktree);
  const git = repository(checkout.path, ".");
  if (checkout.commit === candidate.commit) {
    if (readCleanGitHead(checkout.path, ".") !== candidate.commit) throw new Error("The committed checkout changed");
    return;
  }
  if (checkout.commit !== candidate.worktree.baseCommit || stagedTree(git) !== candidate.tree)
    throw new Error("The staged implementation no longer matches the verified candidate");
  git("update-ref", `refs/heads/${candidate.worktree.branch}`, candidate.commit, candidate.worktree.baseCommit);
  if (readCleanGitHead(checkout.path, ".") !== candidate.commit)
    throw new Error("The finalized checkout did not match the verified candidate");
}
