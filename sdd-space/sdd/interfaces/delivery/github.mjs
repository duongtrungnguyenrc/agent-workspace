import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const fields = "number,url,state,headRefOid,baseRefName,mergeCommit";

function command(executable, args) {
  return execFileSync(executable, args, {
    encoding: "utf8",
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
    timeout: 45_000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function deliver(input, repository, base, remote) {
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository ?? "") || !base || !remote || remote.startsWith("-"))
    throw new Error("Usage: github.mjs OWNER/REPOSITORY BASE_BRANCH REMOTE");
  if (
    !/^sdd-[1-9]\d*-[a-f0-9]{64}(?:-[a-f0-9]{40}(?:[a-f0-9]{24})?)?$/.test(input.branch) ||
    !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(input.commit)
  )
    throw new Error("Invalid workflow branch or candidate");
  command("git", ["check-ref-format", `refs/heads/${base}`]);
  const gh = (...args) => command("gh", ["pr", ...args, "--repo", repository]);
  const checked = (pr) => {
    if (pr.headRefOid !== input.commit || pr.baseRefName !== base) throw new Error("Pull request candidate changed");
    if (!["OPEN", "MERGED"].includes(pr.state)) throw new Error("Pull request is closed");
    return {
      id: String(pr.number),
      url: pr.url,
      head: pr.headRefOid,
      state: pr.state.toLowerCase(),
      ...(pr.mergeCommit?.oid && { merge_commit: pr.mergeCommit.oid }),
    };
  };

  if (input.operation === "ensure_pr") {
    const matches = JSON.parse(gh("list", "--head", input.branch, "--base", base, "--state", "all", "--json", fields));
    if (matches.length > 1) throw new Error("Multiple pull requests use the workflow branch");
    if (matches.length === 1) return checked(matches[0]);
    command("git", ["push", "--", remote, `${input.commit}:refs/heads/${input.branch}`]);
    const created = gh(
      "create",
      "--head",
      input.branch,
      "--base",
      base,
      "--title",
      `SDD-${input.ticket_id} ${input.title}`,
      "--body",
      `Workflow run ${input.run_id}\n\nVerified commit ${input.commit}`,
    );
    return checked(JSON.parse(gh("view", created, "--json", fields)));
  }

  if (input.operation !== "merge_pr" || !/^[1-9]\d*$/.test(input.pull_request?.id))
    throw new Error("Expected a workflow merge request with its published PR number");
  const number = input.pull_request.id;
  const existing = checked(JSON.parse(gh("view", number, "--json", fields)));
  if (existing.url !== input.pull_request.url) throw new Error("Pull request identity changed");
  if (existing.state === "merged") return existing;
  gh("merge", number, "--merge", "--match-head-commit", input.commit);
  return checked(JSON.parse(gh("view", number, "--json", fields)));
}

try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const [repository, base, remote = "origin"] = process.argv.slice(2);
  console.log(JSON.stringify(deliver(input, repository, base, remote)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
