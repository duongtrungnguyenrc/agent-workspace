import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const workspaceRoot = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const sourceRoot = join(workspaceRoot, "source");
const worktreesRoot = join(sourceRoot, ".worktrees");
const usage = `Usage: pnpm sdd:worktree --ticket <SDD-id> --branch <ticket-branch>
  [--source-branch <branch>] [--source-commit <commit>] <source/project>...

Provide at least one source ref. With both options, the commit must be on the
source branch's history. For different refs per project, run separate commands.
Use a local branch name, a remote-tracking branch such as origin/main, or a
full branch ref. The script uses local Git data and does not fetch.
`;

function git(cwd, args, allowedStatuses = [0]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (!allowedStatuses.includes(result.status)) {
    throw new Error(`${cwd}: ${result.stderr.trim() || `git ${args.join(" ")} failed`}`);
  }
  return result;
}

function isInside(parent, path) {
  const child = relative(parent, path);
  return child !== "" && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function commit(repo, ref) {
  return git(repo, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).stdout.trim();
}

function requireAncestor(repo, base, tip, label) {
  if (git(repo, ["merge-base", "--is-ancestor", base, tip], [0, 1]).status === 1) {
    throw new Error(`${repo}: ${label} does not contain ${base}`);
  }
}

function sourceBranchCommit(repo, branch) {
  const refs = branch.startsWith("refs/") ? [branch] : [`refs/heads/${branch}`, `refs/remotes/${branch}`];
  for (const ref of refs) {
    if (!/^refs\/(heads|remotes)\//.test(ref)) break;
    git(repo, ["check-ref-format", ref]);
    if (git(repo, ["show-ref", "--verify", "--quiet", ref], [0, 1]).status === 0) {
      return commit(repo, ref);
    }
  }
  throw new Error(`${repo}: source branch ${branch} is unavailable locally`);
}

function assertDestination(path) {
  // Reject symlinks even when the final destination doesn't exist yet.
  let current = workspaceRoot;
  for (const part of relative(workspaceRoot, path).split(sep)) {
    current = join(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry) return false;
    if (!entry.isDirectory()) throw new Error(`${current}: expected a directory`);
    if (
      current !== path &&
      isInside(worktreesRoot, current) &&
      lstatSync(join(current, ".git"), { throwIfNoEntry: false })
    ) {
      throw new Error(`${path}: destination is inside an existing checkout at ${current}`);
    }
  }
  return true;
}

function commonDir(repo) {
  return git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim();
}

function planWorktree(project, { ticket, branch, "source-branch": sourceBranch, "source-commit": sourceCommit }) {
  const repo = realpathSync(resolve(workspaceRoot, project));
  if (!isInside(sourceRoot, repo) || repo === worktreesRoot || isInside(worktreesRoot, repo)) {
    throw new Error(`${project}: expected a source project checkout under source/`);
  }
  if (git(repo, ["rev-parse", "--show-toplevel"]).stdout.trim() !== repo) {
    throw new Error(`${project}: pass the subproject's Git root`);
  }

  const branchBase = sourceBranch && sourceBranchCommit(repo, sourceBranch);
  const base = sourceCommit ? commit(repo, sourceCommit) : branchBase;
  if (branchBase && sourceCommit) requireAncestor(repo, base, branchBase, sourceBranch);

  const path = join(worktreesRoot, ticket, relative(sourceRoot, repo));
  const exists = assertDestination(path);
  if (git(workspaceRoot, ["check-ignore", "-q", "--", relative(workspaceRoot, path)], [0, 1]).status === 1) {
    throw new Error(`${path}: destination must be ignored by the workspace repository`);
  }

  const branchRef = `refs/heads/${branch}`;
  const worktrees = git(repo, ["worktree", "list", "--porcelain", "-z"])
    .stdout.split("\0\0")
    .map((record) => record.split("\0"));
  const registered = worktrees.find((entry) => entry[0] === `worktree ${path}`);
  const inUse = worktrees.find((entry) => entry.includes(`branch ${branchRef}`));
  if (inUse && inUse !== registered) {
    throw new Error(`${branch} is already checked out at ${inUse[0].slice("worktree ".length)}`);
  }
  const gitDir = commonDir(repo);
  if (registered || exists) {
    if (!registered || !exists || !registered.includes(`branch ${branchRef}`) || commonDir(path) !== gitDir) {
      throw new Error(`${path}: occupied or stale worktree registration`);
    }
  }

  const branchExists = git(repo, ["show-ref", "--verify", "--quiet", branchRef], [0, 1]).status === 0;
  if (registered && !branchExists) throw new Error(`${path}: registered branch ${branch} is missing`);
  if (branchExists) requireAncestor(repo, base, commit(repo, branchRef), branch);
  return { repo, gitDir, path, base, branchExists, reuse: Boolean(registered) };
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      ticket: { type: "string" },
      branch: { type: "string" },
      "source-branch": { type: "string" },
      "source-commit": { type: "string" },
    },
  });
  if (values.help) {
    console.log(usage);
  } else {
    if (
      !/^SDD-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(values.ticket ?? "") ||
      !values.branch ||
      values.branch.startsWith("-") ||
      !positionals.length ||
      !(values["source-branch"] || values["source-commit"])
    ) {
      throw new Error(usage);
    }
    git(workspaceRoot, ["check-ref-format", `refs/heads/${values.branch}`]);
    const plans = positionals.map((project) => planWorktree(project, values));
    if (new Set(plans.map(({ gitDir }) => gitDir)).size !== plans.length) {
      throw new Error("Pass one checkout per source repository");
    }
    for (const plan of plans) {
      if (plans.some(({ path }) => isInside(plan.path, path))) {
        throw new Error(`Worktree paths overlap under ${plan.path}`);
      }
    }
    for (const { repo, path, base, branchExists, reuse } of plans) {
      if (!reuse) {
        const args = branchExists ? ["--", path, values.branch] : ["-b", values.branch, "--", path, base];
        git(repo, ["worktree", "add", ...args]);
        if (git(path, ["symbolic-ref", "HEAD"]).stdout.trim() !== `refs/heads/${values.branch}`) {
          throw new Error(`${path}: expected branch ${values.branch}`);
        }
      }
      console.log(`${reuse ? "Reused" : "Created"} ${path} (${values.branch}, base ${base})`);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
