import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { executeVerificationChecks } from "../../../sdd/filesystem/verification-executor.ts";

const verifier = {
  kind: "command" as const,
  enforcement: "block" as const,
  program: "node",
  cwd: ".",
  timeoutMs: 2_000,
};

test("verification runs fixed arguments in a confined cwd with a minimal environment and typed reports", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-verifiers-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(workspace, "repo"));
  symlinkSync(tmpdir(), join(workspace, "repo", "escape"), process.platform === "win32" ? "junction" : "dir");
  const programs = new Map([["node", process.execPath]]);
  const checks = await executeVerificationChecks(
    workspace,
    "repo",
    [
      {
        ...verifier,
        id: "pass",
        args: [
          "-e",
          "console.log(JSON.stringify({passed: process.env.CI === '1' && !process.env.HOME, findings: []}))",
        ],
      },
      {
        ...verifier,
        id: "fail",
        args: [
          "-e",
          "console.log(JSON.stringify({passed: false, findings: [{message: 'Bearer fake-verification-token', path: 'src/code.ts', line: 4}]})); process.exitCode = 1",
        ],
      },
      {
        ...verifier,
        id: "malformed",
        args: ["-e", "console.log('not a report')"],
      },
      { ...verifier, id: "unlisted", program: "shell", args: [] },
      { ...verifier, id: "escapes", cwd: "escape", args: [] },
      {
        ...verifier,
        id: "limit",
        args: ["-e", "process.stdout.write('x'.repeat(180000))"],
      },
      {
        ...verifier,
        id: "timeout",
        timeoutMs: 40,
        args: ["-e", "setInterval(() => {}, 1000)"],
      },
      { ...verifier, id: "skipped", enforcement: "off", args: [] },
      {
        id: "guard",
        kind: "path",
        enforcement: "warn",
        forbiddenPaths: ["src"],
      },
    ],
    ["src/code.ts", "src-old/code.ts"],
    programs,
    new AbortController().signal,
  );
  assert.deepEqual(
    checks.map(({ outcome, diagnostic }) => [outcome, diagnostic ?? null]),
    [
      ["passed", null],
      ["failed", null],
      ["inconclusive", "invalid_report"],
      ["inconclusive", "invalid_program_or_directory"],
      ["inconclusive", "invalid_program_or_directory"],
      ["inconclusive", "output_limit"],
      ["inconclusive", "timeout"],
      ["skipped", null],
      ["failed", null],
    ],
  );
  assert.equal(checks[1].findings[0].message, "[REDACTED]");
  assert.deepEqual(
    checks[8].findings.map(({ path }) => path),
    ["src/code.ts"],
  );
});

test("verification cancels a running process before returning", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-verifier-cancel-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const controller = new AbortController();
  const running = executeVerificationChecks(
    workspace,
    ".",
    [
      {
        ...verifier,
        id: "cancel",
        args: ["-e", "setInterval(() => {}, 1000)"],
      },
    ],
    [],
    new Map([["node", process.execPath]]),
    controller.signal,
  );
  const timer = setTimeout(() => controller.abort(), 40);
  t.after(() => clearTimeout(timer));
  assert.equal((await running)[0].diagnostic, "cancelled");
});

test("structured test reports retain individual outcomes and reject contradictory or empty results", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "sdd-test-reports-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));

  const scenarios = [
    { id: "green", exit: 0, cases: [{ id: "handles-empty", outcome: "passed" }] },
    { id: "red", exit: 1, cases: [{ id: "handles-empty", outcome: "failed", failure: "assertion" }] },
    { id: "skipped", exit: 0, cases: [{ id: "handles-empty", outcome: "skipped" }] },
    { id: "empty", exit: 0, cases: [] },
    { id: "setup", exit: 1, cases: [{ id: "handles-empty", outcome: "failed", failure: "runner" }] },
    { id: "contradiction", exit: 1, cases: [{ id: "handles-empty", outcome: "passed" }] },
    {
      id: "mixed",
      exit: 0,
      cases: [
        { id: "handles-empty", outcome: "passed" },
        { id: "handles-null", outcome: "skipped" },
      ],
    },
  ];
  const results = await executeVerificationChecks(
    workspace,
    ".",
    scenarios.map(({ id, exit, cases }) => ({
      ...verifier,
      id,
      report: "test-cases" as const,
      expectedTestIds: id === "green" ? ["handles-empty", "handles-null"] : ["handles-empty"],
      args: [
        "-e",
        "console.log(process.argv[1]); process.exitCode = Number(process.argv[2]);",
        JSON.stringify({ cases }),
        String(exit),
      ],
    })),
    [],
    new Map([["node", process.execPath]]),
    new AbortController().signal,
  );
  assert.deepEqual(
    results.map(({ outcome, diagnostic, cases }) => [outcome, diagnostic, cases?.[0]]),
    [
      ["inconclusive", "missing_test_cases", scenarios[0].cases[0]],
      ["failed", undefined, scenarios[1].cases[0]],
      ["inconclusive", "incomplete_test_run", scenarios[2].cases[0]],
      ["inconclusive", "incomplete_test_run", undefined],
      ["inconclusive", "test_runner_error", scenarios[4].cases[0]],
      ["inconclusive", "invalid_report", undefined],
      ["inconclusive", "incomplete_test_run", scenarios[6].cases[0]],
    ],
  );
});
