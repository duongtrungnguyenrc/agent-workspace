import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { antigravityTool, classifyManagedAction } from "../../cli/agent-native-hook.mjs";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));

test("managed command classification identifies TDD checks and rejects standalone replay", () => {
  assert.deepEqual(
    classifyManagedAction({ name: "shell", input: { command: "sdd tdd-check --ticket 42 --input /tmp/run.json" } }),
    { action: "run-tdd", ticketId: 42, managed: true },
  );
  assert.deepEqual(
    classifyManagedAction({ name: "shell", input: { command: "sdd tdd-check --root . --input /tmp/run.json" } }),
    { action: "run-tdd", managed: false, reason: "standalone-tdd" },
  );
  assert.deepEqual(
    classifyManagedAction({ name: "shell", input: { command: "sdd tdd-check --ticket 7 --input /tmp/run.json" } }),
    { action: "run-tdd", ticketId: 7, managed: true },
  );
  assert.deepEqual(classifyManagedAction({ name: "shell", input: { command: "sdd ticket verify 7 --json" } }), {
    action: "verify",
    ticketId: 7,
    managed: true,
  });
  assert.deepEqual(
    classifyManagedAction({ name: "shell", input: { command: "sdd ticket move 7 --status in_progress" } }),
    { action: "start-implementation", ticketId: 7, managed: true },
  );
});

test("wrapped and chained commands cannot hide delivery or writes in managed sessions", () => {
  const shell = (command: string) => classifyManagedAction({ name: "Bash", input: { command } });
  assert.equal(shell("git -C ./app push origin main")?.action, "deliver");
  assert.equal(shell("cd app && git push")?.managed, false);
  assert.equal(shell("printf x>value.mjs")?.action, "edit");
  assert.equal(shell("git status && git diff"), null);
  assert.equal(shell("echo 'a && git push'"), null);
  assert.equal(shell("sdd tdd-check --ticket 1 --input x --phase bogus")?.managed, false);
});

test("Antigravity normalizes command tools into the shared managed action contract", () => {
  assert.deepEqual(antigravityTool({ name: "run_command", args: { command: "sdd tdd-check --ticket 7" } }), {
    name: "run_command",
    input: { command: "sdd tdd-check --ticket 7" },
  });
});

test("workspace hook setup preserves other Codex hooks and leaves unmanaged sessions alone", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-agent-hooks-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const config = join(cwd, ".codex", "hooks.json");
  const original = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "existing-hook" }] }] } };
  mkdirSync(join(cwd, ".codex"));
  writeFileSync(config, JSON.stringify(original));
  const env = { PATH: process.env.PATH, SDD_WORKSPACE: cwd, SDD_DB: join(cwd, "must-not-open.sqlite") };
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, "agent-hooks", ...args], { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };

  run("install", "--harness", "codex");
  run("install", "--harness", "codex");
  const installed = JSON.parse(readFileSync(config, "utf8"));
  assert.deepEqual(installed.hooks.SessionStart.slice(0, 1), original.hooks.SessionStart);
  assert.equal(installed.hooks.SessionStart.length, 2);
  assert.equal(installed.hooks.SessionStart[1].hooks[0].command, "sdd agent-hooks dispatch --harness codex");
  assert.equal(installed.hooks.UserPromptSubmit[0].hooks[0].command, "sdd agent-hooks dispatch --harness codex");
  for (const event of ["PreToolUse", "PostToolUse"]) {
    assert.match("mcp__sdd_workspace__ticket_progress_log", new RegExp(installed.hooks[event][0].matcher));
    installed.hooks[event][0].matcher = "^mcp__sdd_workspace__ticket_(move|progress_log|request_review)$";
  }
  writeFileSync(config, JSON.stringify(installed));
  run("install", "--harness", "codex");
  const upgraded = JSON.parse(readFileSync(config, "utf8"));
  assert.match("mcp__sdd_workspace__ticket_progress_log", new RegExp(upgraded.hooks.PreToolUse[0].matcher));
  for (const e of ["PreToolUse", "PostToolUse"]) assert.match("exec_command", new RegExp(upgraded.hooks[e][0].matcher));
  assert.equal(run("dispatch", "--harness", "codex"), "");
  assert.equal(existsSync(env.SDD_DB), false);
  run("uninstall", "--harness", "codex");
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")), original);
});

test("runtime work tickets require delivered graph and tracked source before planning and approval", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-plan-intake-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, SDD_WORKSPACE: cwd, SDD_DB: join(cwd, "workspace.sqlite") };
  const run = (args: string[], mode?: string) =>
    spawnSync(process.execPath, [cli, "ticket", ...args, "--json"], {
      cwd,
      env: { ...env, SDD_AGENT_WORKFLOW: mode },
      encoding: "utf8",
    });
  const ok = (args: string[], mode?: string) => {
    const result = run(args, mode);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const git = (...args: string[]) => {
    const result = spawnSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", ...args],
      { cwd, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q");
  writeFileSync(join(cwd, "inventory.mjs"), "export const capacity = 3;\n");
  git("add", "inventory.mjs");
  git("commit", "-qm", "base");
  const group = ok(["create", "--type", "group", "--title", "Inventory"]);
  const feature = ok(["create", "--type", "feature", "--title", "Stock control", "--parent-id", String(group.id)]);
  const child = (type: string, title: string, text: string, mode?: string) =>
    ok(
      ["create", "--type", type, "--title", title, "--parent-id", String(feature.id), "--raw-requirement", text],
      mode,
    );
  const { id } = child("task", "Inventory capacity", "Increase inventory capacity", "work");
  const before = (cmd: string) => {
    const result = spawnSync(process.execPath, [cli, "agent-hooks", "dispatch", "--harness", "codex"], {
      cwd,
      env: { ...env, SDD_AGENT_WORKFLOW: "work" },
      encoding: "utf8",
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "exec_command", tool_input: { cmd } }),
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout || "{}").hookSpecificOutput;
  };
  {
    assert.equal(before("touch inventory.mjs")?.permissionDecision, "deny", "work needs assignment");
    assert.match(run(["pipeline", String(id), "--pipeline-status", "success"]).stderr, /review|verification/i);
    assert.match(run(["approve", String(id)], "work").stderr, /local user/i);
    assert.match(run(["update", String(id), "--pipeline-status", "success"]).stderr, /delivery/i);
  }
  const policy = child("decision", "Fulfillment rules", "Limit bulk orders to existing slots");
  const plan = [
    "update",
    String(id),
    "--specification",
    "Increase inventory capacity",
    "--execution-plan",
    "- [ ] Verify increased capacity",
  ];
  assert.match(run(plan).stderr, /planning context/);
  const context = () =>
    ok(["agent-context", String(id), "--role", "planning", "--query", "capacity", "--path", "inventory.mjs"]);
  const delivered = context();
  assert.equal(delivered.code.content, "export const capacity = 3;\n");
  assert.ok(!delivered.knowledge.results.some((row: { ticket_id: number }) => row.ticket_id === policy.id));
  assert.deepEqual(
    delivered.planning_evidence?.graph_revisions,
    [{ ticket_id: policy.id, revision_id: policy.knowledge_revisions[0].revision_id }],
    "RH-02: exact graph evidence must include relevant revisions outside ranked search",
  );
  assert.match(
    before(`sdd ticket update ${id} --specification "Increase inventory capacity"`)?.permissionDecisionReason ?? "",
    /conflict assessment/i,
  );
  const source = join(cwd, "inventory.mjs");
  const prefix = "//" + "x".repeat(9000);
  writeFileSync(source, prefix + "A");
  assert.equal(context().code.content.length, 8192);
  writeFileSync(source, prefix + "B");
  assert.match(run(plan).stderr, /tracked source changed/i, "RH-02-F: a tail edit must invalidate planning");
  assert.equal(ok(["get", String(id)]).specification, "");
  writeFileSync(source, delivered.code.content);
  context();
  const changed = ok(["update", String(policy.id), "--raw-requirement", "Reserve two slots for fulfillment"]);
  assert.match(run(plan).stderr, /graph evidence changed/i);
  assert.equal(ok(["get", String(id)]).specification, "");
  assert.deepEqual(context().planning_evidence.graph_revisions, [
    { ticket_id: policy.id, revision_id: changed.knowledge_revisions[0].revision_id },
  ]);
  const destination = ok(["create", "--type", "feature", "--title", "Dispatch", "--parent-id", String(group.id)]);
  assert.match(run([...plan, "--parent-id", String(destination.id)]).stderr, /change.*scope.*separately/i);
  assert.equal(ok(["get", String(id)]).parent_id, feature.id);
  assert.match(run(plan).stderr, /conflict assessment/i);
  const assess = (items: (typeof policy)[]) =>
    ok([
      "conflict-assess",
      String(id),
      ...plan.slice(2),
      "--checks",
      JSON.stringify(
        items.map((item) => ({
          revision_id: item.knowledge_revisions[0].revision_id,
          field: "raw_requirement",
          quote: item.raw_requirement.slice(0, 30),
          proposal_quote: "Increase inventory capacity",
          outcome: "compatible",
          reason: "Inventory capacity respects " + item.title,
        })),
      ),
    ]);
  const unsupported = {
    revision_id: changed.knowledge_revisions[0].revision_id,
    field: "raw_requirement",
    outcome: "compatible",
    reason: "Everything is compatible",
    quote: "Made up evidence",
    proposal_quote: "Inventory capacity",
  };
  const attempt = (check: typeof unsupported) =>
    run(["conflict-assess", String(id), ...plan.slice(2), "--checks", JSON.stringify([check])]);
  assert.match(attempt(unsupported).stderr, /citation/i);
  assert.match(
    attempt({ ...unsupported, quote: "Reserve two slots", proposal_quote: "Made up proposal" }).stderr,
    /citation/i,
  );
  assess([changed]);
  assert.match(run([...plan.slice(0, -1), "- [ ] Other candidate"]).stderr, /conflict assessment/i);
  ok(plan);
  assert.match(run(["approve", String(id)]).stderr, /planning context/);
  const refreshed = context();
  git("commit", "--allow-empty", "-qm", "move tracked HEAD");
  assert.match(run(["approve", String(id)]).stderr, /tracked source changed/i);
  assert.equal(ok(["get", String(id)]).user_reviewed, false);
  assert.notEqual(context().code.head, refreshed.code.head);

  const alternate = child("decision", "Overflow handling", "Reserve no slots for fulfillment");
  const link = (from: typeof policy, to: typeof policy, type: string) =>
    ok([
      "link-revision",
      String(from.id),
      "--from-revision-id",
      String(from.knowledge_revisions[0].revision_id),
      "--to-revision-id",
      String(to.knowledge_revisions[0].revision_id),
      "--link-type",
      type,
    ]);
  link(alternate, changed, "contradicts");
  assert.match(run(["approve", String(id)]).stderr, /unresolved.*conflict/i);
  assert.match(
    run(["agent-context", String(id), "--role", "planning", "--query", "capacity", "--path", "inventory.mjs"]).stderr,
    /unresolved.*conflict/i,
  );
  link(changed, alternate, "supersedes");
  assert.match(
    run(["agent-context", String(id), "--role", "planning", "--query", "capacity", "--path", "inventory.mjs"]).stderr,
    /unresolved.*conflict/i,
  );
  const check = ok(["search-knowledge", String(id), "--view", "current", "--query", "capacity"]).check;
  const conflictArgs = [
    String(id),
    "--conflict-id",
    String(check.conflict_ids[0]),
    "--scope-digest",
    check.scope_digest,
  ];
  const resolve = [
    "conflict-resolve",
    ...conflictArgs,
    "--winner",
    String(changed.knowledge_revisions[0].revision_id),
    "--reason",
    "Confirmed reserved capacity",
  ];
  assert.notEqual(run(resolve).status, 0);
  const pair = ok(["conflict-context", ...conflictArgs]);
  assert.match(pair.text, /Reserve no slots/);
  ok(["conflict-assess", ...conflictArgs, "--impact", "Overflow conflicts with reserved inventory"]);
  assert.match(run(resolve, "work").stderr, /local user/i);
  ok(resolve);
  ok(resolve);
  assert.deepEqual(context().planning_evidence.graph_revisions, [
    { ticket_id: policy.id, revision_id: changed.knowledge_revisions[0].revision_id },
  ]);
  const unicode = "Điều chỉnh 📦".repeat(1500);
  const large = child("requirement", "Shipping capacity", unicode);
  const first = context();
  assert.equal(first.planning_evidence.complete, false, "RH-02-D: oversized evidence requires continuation");
  const next = (cursor: number, query = "capacity") => [
    "agent-context",
    String(id),
    "--role",
    "planning",
    "--query",
    query,
    "--path",
    "inventory.mjs",
    "--after-event-id",
    String(cursor),
  ];
  assert.match(run(["approve", String(id)]).stderr, /incomplete/i);
  assert.match(run(next(first.event_id, "different")).stderr, /continuation/i);
  let page = first;
  let body = "";
  for (let count = 0; count < 30; count++) {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 12288);
    for (const part of page.planning_evidence.documents) {
      if (part.ticket_id !== large.id) continue;
      assert.equal(part.revision_id, large.knowledge_revisions[0].revision_id);
      assert.equal(part.offset, body.length);
      body += part.text;
    }
    if (page.planning_evidence.complete) break;
    page = ok(next(page.event_id));
  }
  assert.equal(page.planning_evidence.complete, true);
  assert.equal(JSON.parse(body).raw_requirement, unicode);
  assert.match(run(next(first.event_id)).stderr, /continuation/i);
  assert.match(run(["approve", String(id)]).stderr, /conflict assessment/i);
  assess([changed, large]);
  ok(["approve", String(id)]);
  const move = ["move", String(id), "--status", "in_progress"];
  assert.match(run(move, "work").stderr, /assignment/);
  const manual = run(move);
  assert.equal(manual.status, 0, `manual-status-without-assignment\n${manual.stderr}`);
  assert.equal(JSON.parse(manual.stdout).status, "in_progress");
});

test("native work prompts receive graph intake without opening a database in read-only mode", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-agent-intake-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const db = join(cwd, "workspace.sqlite");
  const env = { PATH: process.env.PATH, SDD_WORKSPACE: cwd, SDD_DB: db };
  const run = (args: string[], mode?: string, input?: object) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env: { ...env, SDD_AGENT_WORKFLOW: mode },
      encoding: "utf8",
      input: input && JSON.stringify(input),
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const dispatch = (mode: string, prompt: string) =>
    run(["agent-hooks", "dispatch", "--harness", "claude-code"], mode, {
      hook_event_name: "UserPromptSubmit",
      session_id: "native-intake-fixture",
      prompt,
    });
  assert.equal(dispatch("read-only", "Explain inventory"), "");
  assert.equal(existsSync(db), false);
  const ticket = JSON.parse(run(["ticket", "create", "--type", "task", "--title", "Inventory capacity", "--json"]));
  const intake = (prompt: string) =>
    JSON.parse(JSON.parse(dispatch("work", prompt)).hookSpecificOutput.additionalContext);
  const direct = intake(`Implement SDD-${ticket.id}`);
  assert.equal(direct.ticket_id, ticket.id);
  assert.equal(
    direct.decision?.action,
    "load-planning-context",
    "RH-01-I: explicit task must carry a bounded decision",
  );
  const group = JSON.parse(run(["ticket", "create", "--type", "group", "--title", "Warehouse", "--json"]));
  assert.equal(intake(`Plan SDD-${group.id}`).decision.action, "select-task");
  const feature = JSON.parse(
    run(["ticket", "create", "--type", "feature", "--parent-id", String(group.id), "--title", "Stock", "--json"]),
  );
  const parent = intake(`Implement SDD-${feature.id}`);
  assert.equal(parent.scope.id, feature.id);
  assert.equal(parent.decision.action, "select-task");
  assert.equal(parent.ticket_id, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(parent)) <= 4096);
  const unknown = intake("Implement SDD-99999999 Inventory");
  assert.equal(unknown.ticket_id, undefined);
  assert.equal(unknown.decision.action, "request-scope");
  assert.deepEqual(unknown.candidates, []);
  assert.ok(
    intake("New request: Inventory capacity").candidates.some(
      (candidate: { id: number }) => candidate.id === ticket.id,
    ),
  );
  assert.deepEqual(intake("New request: unrelated quartz satellites").candidates, []);
});

test("Antigravity workspace hooks install once, inject intake and preserve unrelated definitions", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-antigravity-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const config = join(cwd, ".agents", "hooks.json");
  mkdirSync(join(cwd, ".agents"));
  const original = { formatter: { PostToolUse: [{ matcher: "write_file", hooks: [{ command: "fmt" }] }] } };
  writeFileSync(config, JSON.stringify(original));
  const db = join(cwd, "workspace.sqlite");
  const run = (action: string, input?: object, mode?: string) =>
    spawnSync(process.execPath, [cli, "agent-hooks", action, "--harness", "antigravity"], {
      cwd,
      env: { PATH: process.env.PATH, SDD_WORKSPACE: cwd, SDD_DB: db, SDD_AGENT_WORKFLOW: mode },
      input: input && JSON.stringify(input),
      encoding: "utf8",
    });
  const ok = (action: string, input?: object, mode?: string) => {
    const result = run(action, input, mode);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(ok("install").changed, true);
  assert.equal(ok("install").changed, false);
  const installed = JSON.parse(readFileSync(config, "utf8"));
  const integration = new URL("../../integrations/antigravity/runtime/", import.meta.url);
  const manifest = (file: string) => JSON.parse(readFileSync(new URL(file, integration), "utf8"));
  assert.deepEqual(installed, { ...original, ...manifest("hooks.json") });
  assert.deepEqual(manifest("mcp_config.json").mcpServers.sdd_workspace, {
    command: "sdd-mcp",
    args: ["--workspace"],
  });
  const hooks = installed["sdd-space"];
  const command = "sdd agent-hooks dispatch --harness antigravity";
  assert.equal(hooks.SessionStart[0].command, command);
  assert.equal(hooks.PreInvocation[0].command, command);
  for (const name of ["PreToolUse", "PostToolUse"]) {
    assert.equal(hooks[name][0].hooks[0].command, command);
    const matcher = new RegExp("^(?:" + hooks[name][0].matcher + ")$");
    for (const tool of [
      "call_mcp_tool",
      "mcp_sdd_workspace_ticket_move",
      "mcp_sdd_workspace_ticket_request_review",
      "mcp_sdd_workspace_ticket_progress_log",
      "run_command",
      "write_file",
      "edit_file",
    ])
      assert.ok(matcher.test(tool));
  }
  for (const event of ["PreToolUse", "PostToolUse"]) {
    hooks[event][0].matcher =
      "call_mcp_tool|mcp_sdd_workspace_ticket_move|mcp_sdd_workspace_ticket_request_review|mcp_sdd_workspace_ticket_progress_log";
  }
  writeFileSync(config, JSON.stringify(installed));
  assert.equal(ok("install").changed, true);
  assert.equal(ok("install").changed, false);
  const prompt = {
    hookEventName: "PreInvocation",
    conversationId: "agy-first",
    invocationNum: 0,
    lastUserInput: "Plan inventory",
  };
  assert.deepEqual(ok("dispatch", prompt), {});
  assert.deepEqual(ok("dispatch", prompt, "read-only"), {});
  assert.deepEqual(ok("dispatch", { ...prompt, invocationNum: 1 }, "work"), {});
  assert.equal(existsSync(db), false);
  const result = ok("dispatch", prompt, "work");
  assert.equal(JSON.parse(result.injectSteps[0].systemMessage.systemMessage).decision.stage, "scope-pending");
  assert.equal(ok("uninstall").changed, true);
  assert.equal(ok("uninstall").changed, false);
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")), original);
  const custom = JSON.stringify({ ...original, "sdd-space": { enabled: false } });
  writeFileSync(config, custom);
  for (const action of ["install", "uninstall"]) {
    assert.notEqual(run(action).status, 0);
    assert.equal(readFileSync(config, "utf8"), custom);
  }
});

test("plugin matchers include managed progress updates on both tool events", () => {
  for (const [path, tool, events] of [
    ["claude-code/runtime/hooks/hooks.json", "mcp__sdd_workspace__ticket_progress_log", ["PreToolUse", "PostToolUse"]],
    ["copilot/runtime/hooks.json", "sdd_workspace-ticket_progress_log", ["preToolUse", "postToolUse"]],
  ] as const) {
    const { hooks } = JSON.parse(readFileSync(new URL("../../integrations/" + path, import.meta.url), "utf8"));
    for (const event of events) {
      const matcher = new RegExp("^(?:" + hooks[event][0].matcher + ")$");
      assert.match(tool, matcher);
      assert.match("write_file", matcher);
      assert.doesNotMatch("read_file", matcher);
      assert.match("shell", matcher);
    }
  }
});

test("native dispatch denies standalone replay in assigned sessions on all hosts", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-command-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const command = "sdd tdd-check --root=. --input snapshots.json";
  for (const [host, event] of Object.entries({
    codex: { hook_event_name: "PreToolUse", tool_name: "exec_command", tool_input: { cmd: command } },
    "claude-code": { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } },
    copilot: { toolName: "bash", toolArgs: JSON.stringify({ command }) },
    antigravity: { hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: command } } },
  })) {
    const r = spawnSync(
      process.execPath,
      [cli, "agent-hooks", "dispatch", "--harness", host, ...(host === "copilot" ? ["--event", "preToolUse"] : [])],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          SDD_WORKSPACE: cwd,
          SDD_DB: join(cwd, "db"),
          SDD_AGENT_TICKET_ID: "7",
          SDD_ASSIGNMENT_TOKEN: "a".repeat(43),
        },
        input: JSON.stringify(event),
        encoding: "utf8",
      },
    );
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput?.permissionDecision ?? out.permissionDecision ?? out.decision, "deny", host);
  }
  assert.equal(classifyManagedAction({ name: "bash", input: { command: "echo sdd ticket verify 42" } }), null);
});

test("bound CLI rejects mismatched verify, standalone TDD and agent confirmation before reading files", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-bound-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const args of [
    ["ticket", "verify", "8"],
    ["tdd-check", "--ticket", "8", "--input", "missing.json"],
    ["ticket", "approve", "7"],
    ["ticket", "local-review", "7", "--status", "confirmed"],
    ["tdd-check", "--root", ".", "--input", "missing.json"],
  ]) {
    const r = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env: {
        PATH: process.env.PATH,
        SDD_WORKSPACE: cwd,
        SDD_DB: join(cwd, "db"),
        SDD_AGENT_TICKET_ID: "7",
        SDD_ASSIGNMENT_TOKEN: "a".repeat(43),
      },
      encoding: "utf8",
    });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /assignment|local user|requires --ticket/i);
    assert.equal(existsSync(join(cwd, "db")), false);
  }
});

test("direct commands reject ambiguous TDD arguments and separate output redirects from delivery", () => {
  const classify = (command: string) => classifyManagedAction({ name: "Bash", input: { command } });
  assert.equal(classify("sdd tdd-check --ticket 7")?.managed, false, "missing-input-denied");
  assert.deepEqual(classify("sdd tdd-check --ticket 7 --phase red"), {
    action: "run-tdd",
    ticketId: 7,
    managed: true,
    phase: "red",
  });
  assert.equal(classify("sdd tdd-check --ticket 7 --phase red --input --json")?.managed, false);
  assert.deepEqual(classify("sdd tdd-check --ticket 7 --red /tmp/red --green /tmp/green"), {
    action: "run-tdd",
    ticketId: 7,
    managed: true,
  });
  assert.equal(classify("sdd tdd-check --ticket 7 --red /tmp/red")?.managed, false);
  assert.equal(
    classify("sdd tdd-check --ticket 7 --red /tmp/red --green /tmp/green --input data.json")?.managed,
    false,
  );
  assert.equal(classify("sdd tdd-check --ticket 7 --ticket 8 --input input.json")?.managed, false);
  assert.equal(classify("git push > /dev/null")?.action, "deliver");
  assert.equal(classify("git status > /dev/null"), null);
  assert.equal(classify("sdd ticket progress-log 7 --step 3 --step-status completed")?.step, "3");
});

test("explicit close after revision drift needs no review and grants no Git delivery rights", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-close-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, SDD_WORKSPACE: cwd, SDD_DB: join(cwd, "db") };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "ticket", ...args, "--json"], { cwd, env, encoding: "utf8" });
  const ok = (...args: string[]) => {
    const r = run(...args);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const id = String(ok("create", "--title", "Fix inventory", "--type", "task", "--execution-plan", "- [ ] Verify").id);
  ok("approve", id);
  ok("update", id, "--title", "Renamed inventory", "--revision-reason", "Clarify title");
  const closed = ok("close", id, "--description", "User accepted");
  assert.equal(closed.status, "closed");
  assert.equal(closed.events.at(-1).payload.description, "User accepted");
  assert.equal(closed.local_review, "pending");
  assert.equal(
    closed.events.some((e: { type: string }) =>
      ["ticket.verification_recorded", "ticket.local_review_confirmed"].includes(e.type),
    ),
    false,
  );
  assert.match(run("add-commit", id, "--commit-hash", "a".repeat(40)).stderr, /verification|local review/i);
  assert.equal(ok("move", id, "--status", "in_review").status, "in_review");
  assert.equal(ok("move", id, "--status", "closed").status, "closed");
});

test("native status moves allow user-directed closure and still reject foreign tickets", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "sdd-status-hook-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, SDD_WORKSPACE: cwd, SDD_DB: join(cwd, "db") };
  const created = spawnSync(
    process.execPath,
    [cli, "ticket", "create", "--type", "task", "--title", "Status", "--json"],
    { cwd, env, encoding: "utf8" },
  );
  assert.equal(created.status, 0, created.stderr);
  const id = JSON.parse(created.stdout).id;
  const pre = (tool_name: string, tool_input: object, bound = false) => {
    const r = spawnSync(process.execPath, [cli, "agent-hooks", "dispatch", "--harness", "codex"], {
      cwd,
      encoding: "utf8",
      env: {
        ...env,
        SDD_AGENT_WORKFLOW: "work",
        ...(bound && { SDD_AGENT_TICKET_ID: String(id), SDD_ASSIGNMENT_TOKEN: "a".repeat(43) }),
      },
      input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "status", tool_name, tool_input }),
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout || "{}").hookSpecificOutput?.permissionDecision;
  };
  const move = "mcp__sdd_workspace__ticket_move";
  assert.equal(pre("exec_command", { cmd: `sdd ticket close ${id}` }), undefined);
  assert.equal(pre(move, { id, status: "closed" }, true), undefined);
  assert.equal(pre(move, { id, status: "in_review" }), undefined);
  assert.equal(pre(move, { id: id + 1, status: "closed" }, true), "deny");
  assert.equal(pre("exec_command", { cmd: "git push" }), "deny");
});
