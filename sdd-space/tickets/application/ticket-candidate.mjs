import { execFileSync, spawnSync } from "node:child_process";
import { fail } from "../../cli/errors.mjs";
import { PolicyDenial } from "../../sdd/runtime/workflow/policy-denial.mjs";
import { readValue } from "../../workspace/command-values.mjs";

function git(args, cwd) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    fail("ticket verification requires a Git checkout");
  }
}

export function cleanCandidate(cwd = process.cwd()) {
  const commit = git(["rev-parse", "--verify", "HEAD^{commit}"], cwd);
  const entries = git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"], cwd);
  if (entries.split("\0").some(entry => entry && entry !== "?? sdd.workspace.json")) {
    throw new PolicyDenial("dirty-candidate", "ticket verification requires a clean Git candidate");
  }
  return commit;
}

export function parseTicketCheck(commandValue) {
  let argv;
  try {
    argv = JSON.parse(readValue(commandValue));
  } catch {
    fail("--command requires a JSON array containing an executable and its arguments");
  }
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    typeof argv[0] !== "string" ||
    !argv[0].trim() ||
    argv.some((item) => typeof item !== "string" || item.includes("\0"))
  ) {
    fail("--command requires a JSON array containing an executable and its arguments");
  }
  return argv;
}

export function executeTicketCheck(commandValue, cwd = process.cwd(), env) {
  const argv = parseTicketCheck(commandValue);
  const commit = cleanCandidate(cwd);
  const { error, status, stdout, stderr } = spawnSync(argv[0], argv.slice(1), {
    cwd,
    env,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (cleanCandidate(cwd) !== commit) fail("the Git candidate changed during verification");
  return {
    command: argv,
    commit,
    passed: !error && status === 0,
    exit_status: status,
    output: [stdout, stderr, error?.message].filter(Boolean).join("\n").slice(-16_000),
  };
}
