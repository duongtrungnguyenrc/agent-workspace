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
  git("add", ".");
  git("commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD");
  const benchmark = process.env.SDD_BENCHMARK_INTERCEPTION === "1";
  const cli = fileURLToPath(
    new URL(benchmark ? "../../../release/cli/sdd.mjs" : "../../../cli/sdd.mjs", import.meta.url),
  );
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
    return spawnSync(process.execPath, [cli, "tdd-check", "--input", input, "--root", directory, "--json"], {
      encoding: "utf8",
    });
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
    const finalCommit = git("rev-parse", "HEAD");
    const redCommit = git("rev-parse", "HEAD~2");
    git("switch", "-qc", "implementation", redCommit);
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
    assert.equal(planning().code.checkout, ".");
    ok(
      "update",
      id,
      "--specification",
      "AC-1: Return zero for the value",
      "--execution-plan",
      "- [ ] Add a regression test\n  AC-1 assert zero. Bearer abcdefghijk\n- [ ] Return zero\n  Replace the constant.",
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
    let review = assignment("review", "--command", JSON.stringify([config.executable, ...config.args]));
    const resume = (token: string) => ok("agent-context", String(id), "--assignment-token", token);
    const native = (harness: string, event: string, fields = {}, token = implementation) => {
      const args = [cli, "agent-hooks", "dispatch", "--harness", harness];
      if (harness === "copilot") args.push("--event", event[0].toLowerCase() + event.slice(1));
      const result = spawnSync(process.execPath, args, {
        cwd: directory,
        env: { ...env, SDD_AGENT_TICKET_ID: id, SDD_ASSIGNMENT_TOKEN: token },
        encoding: "utf8",
        input: JSON.stringify(
          harness === "antigravity"
            ? { conversationId: "agy", hookEventName: event, invocationNum: 1, ...fields }
            : harness === "copilot"
              ? { sessionId: "copilot", ...fields }
              : { session_id: harness, hook_event_name: event, ...fields },
        ),
      });
      assert.equal(result.status, 0, result.stderr);
      assert.ok(!result.stdout.includes(implementation));
      return JSON.parse(result.stdout);
    };
    const progress = (step: number) => ({
      tool_name: "mcp__sdd_workspace__ticket_progress_log",
      tool_input: { id: Number(id), step, step_status: "completed", description: "Checked" },
    });
    const hosts = ["claude-code", "codex"];
    for (const host of [...hosts, "antigravity"]) native(host, "SessionStart");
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
    const moved = {
      tool_name: "mcp__sdd_workspace__ticket_move",
      tool_input: { id: Number(id), status: "in_progress" },
    };
    for (const host of hosts) {
      const injected = native(host, "PostToolUse", moved).hookSpecificOutput?.additionalContext;
      assert.ok(injected, "Inject the active step after moving into implementation");
      assert.equal(JSON.parse(injected).context.ticket.active_step.instructions, "AC-1 assert zero. [REDACTED]");
      assert.doesNotMatch(injected, /abcdefghijk|Replace the constant/);
      assert.deepEqual(native(host, "PostToolUse", moved), {});
      assert.equal(native(host, "PreToolUse", progress(2)).hookSpecificOutput.permissionDecision, "deny");
      assert.deepEqual(native(host, "PreToolUse", progress(1)), {});
    }
    native("codex", "SessionStart");
    const edit = (file_path: string) =>
      native("codex", "PreToolUse", { tool_name: "Edit", tool_input: { file_path: join(directory, file_path) } });
    assert.equal(edit("value.mjs").hookSpecificOutput?.permissionDecision, "deny", "production requires observed Red");
    assert.deepEqual(edit("value.test.mjs"), {});
    assert.equal(edit("../outside").hookSpecificOutput?.permissionDecision, "deny");
    resume(review);
    writeFileSync(input, JSON.stringify({ red }));
    const executeRed = () =>
      spawnSync(process.execPath, [cli, "tdd-check", "--ticket", id, "--phase", "red", "--input", input], {
        cwd: directory,
        env: { ...env, SDD_AGENT_TICKET_ID: id, SDD_ASSIGNMENT_TOKEN: review },
        encoding: "utf8",
      });
    const redCheck = executeRed();
    assert.equal(redCheck.status, 0, redCheck.stderr);
    assert.equal(JSON.parse(redCheck.stdout).run.report.cases[0].assertionId, "expected-zero");
    assert.deepEqual(edit("value.mjs"), {});
    {
      review = assignment("review", "--command", JSON.stringify([config.executable, ...config.args]));
      resume(review);
      assert.equal(
        edit("value.mjs").hookSpecificOutput?.permissionDecision,
        "deny",
        "rotated reviewer invalidates Red",
      );
    }
    assert.equal(executeRed().status, 0);
    git("merge", "--ff-only", finalCommit);
    resume(review);
    assert.match(
      executeRed().stderr,
      /Red snapshot must match/,
      "cannot use an earlier Red snapshot to authorize a later HEAD",
    );
    native("codex", "SessionStart");
    const invocation = () => native("antigravity", "PreInvocation");
    assert.equal(
      JSON.parse(invocation().injectSteps[0].systemMessage.systemMessage).context.ticket.active_step.position,
      1,
    );
    assert.deepEqual(invocation(), {});
    const toolCall = { name: "mcp_sdd_workspace_ticket_progress_log", args: progress(2).tool_input };
    assert.equal(native("antigravity", "PreToolUse", { toolCall }).decision, "deny");
    const lazy = {
      name: "call_mcp_tool",
      args: { ServerName: "sdd_workspace", ToolName: "ticket_progress_log", Arguments: JSON.stringify(toolCall.args) },
    };
    assert.equal(native("antigravity", "PreToolUse", { toolCall: lazy }).decision, "deny");
    assert.deepEqual(
      native("codex", "PreToolUse", {
        tool_name: progress(1).tool_name,
        tool_input: { id: Number(id), description: "Note only" },
      }),
      {},
    );
    assert.match(ticket(...complete("1")).stderr, /assignment/i);
    assert.match(ticket(...complete("2"), "--assignment-token", implementation).stderr, /active plan step/);
    ok(...complete("1"), "--assignment-token", implementation);
    assert.match(ticket(...complete("2"), "--assignment-token", implementation).stderr, /stale/);
    const delivered = native("codex", "PostToolUse", progress(1)).hookSpecificOutput.additionalContext;
    assert.equal(JSON.parse(delivered).context.ticket.active_step.instructions, "Replace the constant.");
    assert.equal(native("claude-code", "PreToolUse", progress(2)).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(
      JSON.parse(invocation().injectSteps[0].systemMessage.systemMessage).context.ticket.active_step.title,
      "Return zero",
    );
    const restart = native("claude-code", "SessionStart", { source: "resume" });
    assert.equal(
      JSON.parse(restart.hookSpecificOutput.additionalContext).checkpoint.id,
      JSON.parse(delivered).checkpoint.id,
    );
    assert.deepEqual(native("claude-code", "PreToolUse", progress(2)), {});
    ok(...complete("2"), "--assignment-token", implementation);
    assert.equal(JSON.parse(invocation().injectSteps[0].systemMessage.systemMessage).context.ticket.active_step, null);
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
    const session = native("codex", "SessionStart", {}, review);
    assert.equal(JSON.parse(session.hookSpecificOutput.additionalContext).next_action, "run-tdd");
    const command = (cmd: string) => ({ tool_name: "exec_command", tool_input: { cmd } });
    const cycle = command(`pnpm sdd tdd-check --ticket ${id} --input "${input}"`);
    const verify = command(`sdd ticket verify ${id}`);
    const pre = (tool: object) => native("codex", "PreToolUse", tool, review);
    const post = (tool: object) => native("codex", "PostToolUse", tool, review);
    assert.equal(pre(verify).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(pre(command("git push")).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(pre(command("sdd tdd-check --root .")).hookSpecificOutput.permissionDecision, "deny");
    assert.match(post(cycle).hookSpecificOutput.additionalContext, /run-tdd/);
    writeFileSync(input, JSON.stringify({ red, green }));
    const tools = [
      ["codex", cycle],
      ["claude-code", { tool_name: "Bash", tool_input: { command: cycle.tool_input.cmd } }],
      ["antigravity", { toolCall: { name: "run_command", args: { CommandLine: cycle.tool_input.cmd } } }],
      ["copilot", { toolName: "bash", toolArgs: JSON.stringify({ command: cycle.tool_input.cmd }) }],
    ] as const;
    for (const [host] of tools) if (host !== "codex") native(host, "SessionStart", {}, review);
    const samples: number[] = [];
    for (let round = 0; round < (benchmark ? 5 : 1); round++) {
      for (const [host, tool] of tools) {
        const start = performance.now();
        assert.deepEqual(native(host, "PreToolUse", tool, review), {});
        samples.push(performance.now() - start);
      }
    }
    if (benchmark) {
      const sorted = [...samples].sort((a, b) => a - b);
      t.diagnostic(
        JSON.stringify({
          metric: "assigned-tdd-preflight",
          hosts: tools.map(([host]) => host),
          samples,
          p50: sorted[9],
          p95: sorted[18],
        }),
      );
    }
    const verified = managed({ red, green });
    assert.equal(verified.status, 0, verified.stderr);
    assert.match(post(cycle).hookSpecificOutput.additionalContext, /verify/);
    for (const [host, tool] of tools) {
      const response = native(host, "PostToolUse", tool, review);
      const body =
        response.hookSpecificOutput?.additionalContext ??
        response.additionalContext ??
        response.injectSteps?.[0].systemMessage.systemMessage;
      assert.ok(Buffer.byteLength(body) <= 12288);
      assert.equal(JSON.parse(body).next_action, "verify");
    }
    assert.equal(ok("get", id).events.filter((e: { type: string }) => e.type === "ticket.tdd_executed").length, 1);
    const originalBranch = git("branch", "--show-current");
    git("switch", "-qc", "other-branch");
    assert.equal(pre(verify).hookSpecificOutput?.permissionDecision, "deny", "same commit on another branch");
    git("switch", "-q", originalBranch);
    assert.deepEqual(pre(verify), {});
    assert.notEqual(managed({ red: green, green }).status, 0);
    assert.equal(pre(verify).hookSpecificOutput?.permissionDecision, "deny", "failed replay invalidates prior proof");
    assert.equal(managed({ red, green }).status, 0);
    assert.equal(ok("verify", String(id), "--assignment-token", review).passed, true);
    assert.match(post(verify).hookSpecificOutput.additionalContext, /request-review/);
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
    const conflict = ok("create", "--type", "task", "--title", "Return one");
    const current = ok("get", id);
    ok(
      "link-revision",
      id,
      "--from-revision-id",
      String(current.knowledge_revisions[0].revision_id),
      "--to-revision-id",
      String(conflict.knowledge_revisions[0].revision_id),
      "--link-type",
      "contradicts",
    );
    const blocked = resume(review);
    assert.equal(blocked.next_action, "resolve-conflict");
    assert.equal(blocked.context.knowledge.check.state, "blocked");
    assert.equal(blocked.context.knowledge.next.tool, "ticket_conflict_context");
    assert.match(
      ticket(
        "local-review",
        id,
        "--status",
        "confirmed",
        "--verification-event-id",
        String(current.verification_event_id),
      ).stderr,
      /unresolved.*conflict/i,
    );
    assert.match(ticket("verify", id, "--assignment-token", review).stderr, /unresolved.*conflict/i);
    const pair = blocked.context.knowledge.next.arguments;
    const keys = [id, "--conflict-id", String(pair.conflict_id), "--scope-digest", pair.scope_digest];
    ok("conflict-context", ...keys);
    ok("conflict-assess", ...keys, "--impact", "One would violate the verified zero behavior");
    ok(
      "conflict-resolve",
      ...keys,
      "--winner",
      String(current.knowledge_revisions[0].revision_id),
      "--reason",
      "Keep approved zero behavior",
    );
    resume(review);
    assert.match(
      ticket(
        "local-review",
        id,
        "--status",
        "confirmed",
        "--verification-event-id",
        String(current.verification_event_id),
      ).stderr,
      /Graph changed since verification/,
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
