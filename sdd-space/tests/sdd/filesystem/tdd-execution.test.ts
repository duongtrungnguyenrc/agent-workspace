import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("tdd-check executes real native tests on the test-only, implementation and final Git snapshots", async (t) => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sdd-tdd-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", ...args],
      { cwd: directory, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
    ).trim();
  git("init", "-q");
  writeFileSync(join(directory, ".gitattributes"), "*.mjs text eol=lf\n");
  writeFileSync(join(directory, "value.mjs"), "export const value = 1;\n");
  writeFileSync(
    join(directory, "reporter.mjs"),
    `
export default async function* (events) {
  const cases = [];
  for await (const { type, data } of events) {
    if (data.nesting !== 0 || data.name !== "returns zero") continue;
    if (type === "test:pass") cases.push({ id: data.name, outcome: data.skip ? "skipped" : "passed" });
    if (type === "test:fail") {
      const cause = data.details.error.cause;
      const assertionFailed = cause?.code === "ERR_ASSERTION";
      cases.push({
        id: data.name, outcome: "failed", failure: assertionFailed ? "assertion" : "runner",
        ...(assertionFailed && { assertionId: cause.message.split("\\n")[0] })
      });
    }
  }
  yield JSON.stringify({ cases });
}`,
  );
  git("add", ".");
  git("commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD");
  const cli = fileURLToPath(new URL("../../../cli/sdd.mjs", import.meta.url));
  const env = { ...process.env, SDD_WORKSPACE: directory, SDD_DB: join(directory, "workspace.sqlite") };
  const ticket = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "ticket", ...args, "--json"], {
      cwd: directory,
      env,
      encoding: "utf8",
    });
  const ok = (...args: string[]) => {
    const result = ticket(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const testFile = join(directory, "value.test.mjs");
  writeFileSync(
    testFile,
    `
import { test } from "node:test";
import assert from "node:assert/strict";
import { value } from "./value.mjs";
test("returns zero", () => assert.equal(value, 0, "expected-zero"));
`,
  );
  const parent = mkdtempSync(join(realpathSync(tmpdir()), "sdd-tdd-checkouts-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  git("add", ".");
  git("commit", "-qm", "red");
  const red = join(parent, "red");
  git("worktree", "add", "--detach", red, "HEAD");
  writeFileSync(join(directory, "value.mjs"), "export const value = 0;\n");
  git("commit", "-qam", "green");
  const green = join(parent, "green");
  git("worktree", "add", "--detach", green, "HEAD");
  writeFileSync(join(directory, "value.mjs"), "const zero = 0;\nexport const value = zero;\n");
  git("commit", "-qam", "refactor");

  const input = join(parent, "run.json");
  const run = (config: unknown) => {
    writeFileSync(input, JSON.stringify(config));
    return spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../../../cli/sdd.mjs", import.meta.url)),
        "tdd-check",
        "--input",
        input,
        "--root",
        directory,
        "--json",
      ],
      { encoding: "utf8" },
    );
  };
  const config = {
    criterionId: "AC-1",
    testId: "returns zero",
    expectedRedAssertion: "expected-zero",
    baseCommit,
    red,
    green,
    testFiles: ["value.test.mjs"],
    executable: process.execPath,
    args: ["--test", "--test-reporter=./reporter.mjs", "value.test.mjs"],
  };
  const result = run(config);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(
    output.runs.map(({ report }: { report: { cases: { outcome: string }[] } }) => report.cases[0].outcome),
    ["failed", "passed", "passed"],
  );
  await t.test("a managed ticket requires its pinned native cycle before verification and review", () => {
    writeFileSync(join(directory, ".gitignore"), "workspace.sqlite*\n");
    writeFileSync(
      join(directory, ".sdd-agent-policy.json"),
      JSON.stringify({
        version: 1,
        tdd: {
          criterionId: "AC-1",
          testId: "returns zero",
          expectedRedAssertion: "expected-zero",
          testFiles: ["value.test.mjs", "reporter.mjs"],
        },
      }),
    );
    git("add", ".gitignore", ".sdd-agent-policy.json");
    git("commit", "-qm", "pin policy");
    const intake = (prompt: string) => {
      const result = spawnSync(process.execPath, [cli, "agent-hooks", "dispatch", "--harness", "claude-code"], {
        cwd: directory,
        env: { ...env, SDD_AGENT_WORKFLOW: "work" },
        encoding: "utf8",
        input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "managed-tdd-fixture", prompt }),
      });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(JSON.parse(result.stdout).hookSpecificOutput.additionalContext);
    };
    assert.deepEqual(intake("Return zero from value").candidates, []);
    const draft = spawnSync(
      process.execPath,
      [cli, "ticket", "create", "--type", "task", "--title", "Return zero", "--base-commit", baseCommit, "--json"],
      {
        cwd: directory,
        env: { ...env, SDD_AGENT_WORKFLOW: "work" },
        encoding: "utf8",
      },
    );
    assert.equal(draft.status, 0, draft.stderr);
    const id = String(intake(`Plan SDD-${JSON.parse(draft.stdout).id}`).ticket_id);
    const planning = () => ok("agent-context", id, "--role", "planning", "--query", "value", "--path", "value.mjs");
    planning();
    ok(
      "update",
      id,
      "--specification",
      "AC-1: Return zero for the value",
      "--execution-plan",
      "- [ ] Add a regression test\n- [ ] Return zero",
    );
    planning();
    ok("approve", String(id));
    const assignment = (role: string, ...args: string[]) =>
      ok(
        "agent-assign",
        String(id),
        "--role",
        role,
        "--query",
        "value",
        "--path",
        "value.mjs",
        "--scope",
        JSON.stringify(["value.test.mjs", ".gitignore", ".sdd-agent-policy.json"]),
        ...args,
      ).assignment_token;
    const implementation = assignment("implementation");
    const review = assignment("review", "--command", JSON.stringify([config.executable, ...config.args]));
    const resume = (token: string) => ok("agent-context", String(id), "--assignment-token", token);
    resume(implementation);
    assert.match(
      ticket("agent-context", id, "--assignment-token", implementation, "--categories", "capability").stderr,
      /stage context/,
    );
    ok("move", String(id), "--status", "in_progress", "--assignment-token", implementation);
    const complete = (step: string) => [
      "progress-log",
      id,
      "--step",
      step,
      "--step-status",
      "completed",
      "--description",
      "Completed plan step",
    ];
    assert.match(ticket(...complete("1"), "--assignment-token", implementation).stderr, /stage context/);
    assert.equal(resume(implementation).context.ticket.active_step.title, "Add a regression test");
    assert.match(ticket(...complete("1")).stderr, /assignment/i);
    assert.match(ticket(...complete("2"), "--assignment-token", implementation).stderr, /active plan step/);
    ok(...complete("1"), "--assignment-token", implementation);
    assert.match(ticket(...complete("2"), "--assignment-token", implementation).stderr, /stale/);
    assert.equal(resume(implementation).context.ticket.active_step.title, "Return zero");
    ok(...complete("2"), "--assignment-token", implementation);
    resume(review);
    assert.match(ticket("verify", String(id), "--assignment-token", review).stderr, /TDD evidence/);
    const managed = (snapshots: object) => {
      writeFileSync(input, JSON.stringify(snapshots));
      return spawnSync(process.execPath, [cli, "tdd-check", "--ticket", String(id), "--input", input], {
        cwd: directory,
        env: { ...env, SDD_AGENT_TICKET_ID: String(id), SDD_ASSIGNMENT_TOKEN: review },
        encoding: "utf8",
      });
    };
    assert.notEqual(managed({ red: green, green }).status, 0);
    const verified = managed({ red, green });
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(ok("verify", String(id), "--assignment-token", review).passed, true);
    resume(review);
    assert.equal(
      ok(
        "local-review",
        String(id),
        "--status",
        "requested",
        "--description",
        "Review the zero-returning candidate and its native proof",
        "--assignment-token",
        review,
      ).local_review,
      "requested",
    );
    writeFileSync(join(directory, "value.mjs"), "export const value = Number(0);\n");
    git("commit", "-qam", "another candidate");
    resume(review);
    assert.match(ticket("verify", id, "--assignment-token", review).stderr, /TDD evidence/);
    git("checkout", "--detach", "HEAD^");
    const replacement = assignment("review", "--command", JSON.stringify([config.executable, ...config.args]));
    resume(replacement);
    assert.match(ticket("verify", id, "--assignment-token", replacement).stderr, /TDD evidence/);
    git("checkout", "-");
  });
  await t.test("rejects Red when the named test failed at a different assertion", () => {
    const wrongAssertion = run({ ...config, expectedRedAssertion: "wrong-assertion" });
    assert.equal(wrongAssertion.status, 2);
    assert.equal(wrongAssertion.stdout, "");
    assert.match(wrongAssertion.stderr, /Expected Red assertion was not observed/);
  });
  assert.equal(run({ ...config, runs: output.runs }).status, 2);
  const fabricated = run({
    ...config,
    args: ["-e", "console.log(JSON.stringify({cases:[{id:'returns zero',outcome:'passed'}]}))"],
  });
  assert.equal(fabricated.status, 2);
  assert.equal(fabricated.stdout, "");
  assert.match(fabricated.stderr, /Unexpected red test outcome/);
  assert.equal(run({ ...config, args: ["-e", "console.log(JSON.stringify({cases:[]}))"] }).status, 2);
  assert.equal(run({ ...config, testId: "nonexistent" }).status, 2);
  writeFileSync(testFile, 'import { test } from "node:test"; test("returns zero", () => {});\n');
  git("commit", "-qam", "weaken test");
  const changed = run(config);
  assert.equal(changed.status, 2);
  assert.equal(changed.stdout, "");
  assert.match(changed.stderr, /Test inputs changed/);
});
