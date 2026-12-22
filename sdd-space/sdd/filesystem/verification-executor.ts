import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { z } from "zod";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import {
  repositoryPath,
  verificationCommandReport,
  verificationFinding,
  verificationTestReport,
  type verificationCheck,
} from "../contracts/verification.ts";

type Check = z.output<typeof verificationCheck>;
type Finding = z.output<typeof verificationFinding>;
type Outcome = "passed" | "failed" | "inconclusive" | "skipped";
type CheckResult = {
  id: string;
  enforcement: Check["enforcement"];
  outcome: Outcome;
  diagnostic?: string;
  findings: Finding[];
  cases?: z.output<typeof verificationTestReport>["cases"];
};
const maxOutput = 128 * 1024;

function isWithin(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function directoryInside(root: string, path: string) {
  const directory = resolve(root, repositoryPath.parse(path));
  if (!isWithin(root, directory) || realpathSync(directory) !== directory || !statSync(directory).isDirectory())
    throw new Error("Verification working directory is unavailable");
  return directory;
}

function runCommand(
  executable: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{ stdout: Buffer; code: number | null } | { diagnostic: string }> {
  return new Promise((done) => {
    if (signal.aborted) return done({ diagnostic: "cancelled" });
    const group = process.platform !== "win32";
    const child = spawn(executable, args, {
      cwd,
      shell: false,
      detached: group,
      env: { LANG: "C", TZ: "UTC", CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let diagnostic: string | undefined;
    const stdout: Buffer[] = [];
    let bytes = 0;
    function stop(reason: string) {
      if (diagnostic) return;
      diagnostic = reason;
      try {
        if (group && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
    function cancelled() {
      stop("cancelled");
    }
    function count(chunk: Buffer) {
      bytes += chunk.length;
      if (bytes > maxOutput) stop("output_limit");
      return bytes <= maxOutput && !diagnostic;
    }
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    signal.addEventListener("abort", cancelled, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (count(chunk)) stdout.push(chunk);
    });
    child.stderr.on("data", count);
    child.once("error", () => stop("spawn_failed"));
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancelled);
      done(diagnostic ? { diagnostic } : { stdout: Buffer.concat(stdout), code });
    });
    if (signal.aborted) cancelled();
  });
}

export async function executeVerificationChecks(
  workspaceRoot: string,
  repository: string,
  checks: readonly Check[],
  changedPaths: readonly string[],
  programs: ReadonlyMap<string, string>,
  signal: AbortSignal,
) {
  const workspace = realpathSync(workspaceRoot);
  const root = directoryInside(workspace, repository);
  const results: CheckResult[] = [];
  for (const check of checks) {
    signal.throwIfAborted();
    const { id, enforcement } = check;
    const result: CheckResult = {
      id,
      enforcement,
      outcome: "inconclusive",
      findings: [],
    };
    results.push(result);
    if (enforcement === "off") {
      result.outcome = "skipped";
      continue;
    }
    if (check.kind === "path") {
      const forbidden = changedPaths.filter((path) =>
        check.forbiddenPaths.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)),
      );
      result.outcome = forbidden.length ? "failed" : "passed";
      result.findings = forbidden.slice(0, 100).map((path) => {
        const safePath = repositoryPath.safeParse(redactSensitiveValue(path));
        return {
          check: id,
          severity: enforcement,
          message: "The change touches a protected path",
          ...(safePath.success && { path: safePath.data }),
        };
      });
      continue;
    }
    let executable: string;
    let cwd: string;
    try {
      const approvedPath = programs.get(check.program);
      if (!approvedPath || !isAbsolute(approvedPath)) throw new Error("Unregistered verifier program");
      executable = realpathSync(approvedPath);
      if (isWithin(workspace, executable) || !statSync(executable).isFile())
        throw new Error("Verifier program must be installed outside the workspace");
      cwd = directoryInside(root, check.cwd);
    } catch {
      result.diagnostic = "invalid_program_or_directory";
      continue;
    }
    const command = await runCommand(executable, check.args, cwd, check.timeoutMs, signal);
    if ("diagnostic" in command) {
      result.diagnostic = command.diagnostic;
      continue;
    }
    if (command.code !== 0 && command.code !== 1) {
      result.diagnostic = "unexpected_exit";
      continue;
    }
    try {
      const payload = redactSensitiveValue(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(command.stdout)),
      );
      if (check.report === "test-cases") {
        const { cases } = verificationTestReport.parse(payload);
        const failed = cases.filter(({ outcome }) => outcome === "failed");
        if (failed.some((test) => test.outcome === "failed" && test.failure === "runner")) {
          result.diagnostic = "test_runner_error";
        } else if (cases.length === 0) {
          result.diagnostic = "incomplete_test_run";
        } else if (failed.length > 0 !== (command.code === 1)) {
          throw new Error("Exit status disagrees with the report");
        } else if (cases.some(({ outcome }) => outcome === "skipped")) {
          result.diagnostic = "incomplete_test_run";
        } else if (check.expectedTestIds?.some((id) => !cases.some((test) => test.id === id))) {
          result.diagnostic = "missing_test_cases";
        } else {
          result.outcome = failed.length > 0 ? "failed" : "passed";
        }
        result.cases = cases;
        continue;
      }
      const report = verificationCommandReport.parse(payload);
      if (report.passed !== (command.code === 0)) throw new Error("Exit status disagrees with the report");
      result.outcome = report.passed ? "passed" : "failed";
      result.findings = report.findings.map((finding) =>
        verificationFinding.parse({
          ...finding,
          check: id,
          severity: enforcement,
        }),
      );
    } catch {
      result.outcome = "inconclusive";
      result.diagnostic = "invalid_report";
    }
  }
  return results;
}
