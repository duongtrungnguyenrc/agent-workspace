import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
function fixture(t: TestContext, managed = false, verifier?: string[]) {
  const root = mkdtempSync(join(tmpdir(), "auto-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "source", "inventory");
  mkdirSync(cwd, { recursive: true });
  const env = {
    ...process.env,
    SDD_REVIEW_COMMAND: JSON.stringify(verifier),
    SDD_DB: join(root, "db"),
    SDD_WORKSPACE: root,
  };
  function run(args: string[], event?: object, work = false) {
    const out = execFileSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...env, SDD_AGENT_WORKFLOW: event || work ? "work" : undefined },
      input: JSON.stringify(event),
    });
    return JSON.parse(out || "{}");
  }
  const ticket = (...args: string[]) => run(["ticket", ...args, "--json"]);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.org", ...args], {
      cwd,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "feat/sdd-1-inventory");
  writeFileSync(join(cwd, "stock.js"), "export const stock=1");
  git("add", ".");
  git("commit", "-qm", "base");
  const group = ticket("create", "--type", "group", "--title", "Inventory");
  const id = String(
    ticket(
      "create",
      "--type",
      "task",
      "--title",
      "Inventory stock",
      "--parent-id",
      String(group.id),
      "--specification",
      "Update inventory stock",
      "--execution-plan",
      "- [ ] Update `stock.js` and `stock.test.cjs`",
    ).id,
  );
  run(
    [
      "ticket",
      "agent-context",
      id,
      "--role",
      "planning",
      "--checkout",
      "source/inventory",
      "--path",
      "stock.js",
      "--query",
      "stock",
      "--json",
    ],
    undefined,
    managed,
  );
  ticket("approve", id);
  const hook = (command: string, session_id = "one", prompt = false) =>
    run(["agent-hooks", "dispatch", "--harness", "codex"], {
      session_id,
      cwd,
      hook_event_name: prompt ? "UserPromptSubmit" : "PreToolUse",
      ...(prompt ? { prompt: command } : { tool_name: "exec_command", tool_input: { cmd: command } }),
    }).hookSpecificOutput;
  const db = new DatabaseSync(env.SDD_DB);
  t.after(() => db.close());
  return { ticket, git, hook, db, cwd, id, run, root };
}
test("approved task starts and resumes across hook and CLI processes without a token", (t) => {
  const { id, hook, run, db, cwd } = fixture(t);
  const start = hook("sdd ticket start " + id);
  assert.notEqual(start?.permissionDecision, "deny", JSON.stringify(start));
  assert.doesNotMatch(JSON.stringify(start) || "", /assignment_token/);
  const task = run(["ticket", "start", id, "--json"], undefined, true);
  assert.equal(task.status, "in_progress");
  assert.notEqual(hook("touch stock.js")?.permissionDecision, "deny");
  writeFileSync(join(cwd, "stock.js"), "export const stock=2");
  assert.notEqual(hook("touch stock.js")?.permissionDecision, "deny");
  assert.equal(hook("touch secret.js")?.permissionDecision, "deny");
  assert.equal(db.prepare("select count(*) n from ticket_agent_assignments").get()?.n, 1);
  assert.equal(hook("git push")?.permissionDecision, "deny");
});

test("manual move leaves managed execution ready until the agent starts it", (t) => {
  const { id, db, cwd, hook, run, ticket } = fixture(t, true);
  const move = ["ticket", "move", id, "--status", "in_progress", "--json"];
  const stage = () => db.prepare("select stage from ticket_executions where ticket_id=?").get(id)?.stage;
  assert.equal(ticket("get", id).status, "ready_to_implement");
  assert.throws(() => run(move, undefined, true), /assignment/i);
  assert.equal(run(move).status, "in_progress");
  assert.equal(db.prepare("select count(*) n from ticket_agent_assignments").get()?.n, 0);
  assert.equal(stage(), undefined);

  writeFileSync(
    join(cwd, ".sdd-agent-policy.json"),
    JSON.stringify({
      version: 1,
      tdd: { criterionId: "AC-1", testId: "stock", expectedRedAssertion: "capacity", testFiles: ["stock.test.cjs"] },
    }),
  );
  const start = hook(`sdd ticket move ${id} --status in_progress`);
  assert.notEqual(start?.permissionDecision, "deny", JSON.stringify(start));
  assert.equal(db.prepare("select count(*) n from ticket_agent_assignments").get()?.n, 1);
  assert.equal(run(move).status, "in_progress");
  assert.equal(stage(), "ready");
  assert.equal(run(move, undefined, true).status, "in_progress");
  assert.equal(stage(), "implementing");
  assert.match(hook("touch stock.js")?.permissionDecisionReason, /red-required/i);
});
test("group branch resolves approved child for staged local commit and asks once for extra paths", (t) => {
  const { hook, cwd, git, ticket, id } = fixture(t);
  writeFileSync(join(cwd, "stock.js"), "export const stock=2");
  git("add", "stock.js");
  const cmd = "git commit -m inventory";
  assert.notEqual(hook(cmd)?.permissionDecision, "deny");
  assert.equal(hook("GIT_INDEX_FILE=other git commit -m inventory")?.permissionDecision, "deny");
  assert.equal(hook("git commit -am inventory")?.permissionDecision, "deny");
  assert.equal(hook(cmd + " && git push")?.permissionDecision, "deny");
  writeFileSync(join(cwd, "extra.js"), "extra");
  git("add", "extra.js");
  assert.match(hook(cmd)?.permissionDecisionReason, /continue SDD-1/i);
  hook("continue SDD-1", "other", true);
  assert.equal(hook(cmd)?.permissionDecision, "deny");
  hook("continue SDD-1", "one", true);
  assert.notEqual(hook(cmd)?.permissionDecision, "deny");
  assert.equal(hook(cmd)?.permissionDecision, "deny");
  hook("continue SDD-1", "one", true);
  writeFileSync(join(cwd, "extra.js"), "other");
  git("add", "extra.js");
  assert.equal(hook(cmd)?.permissionDecision, "deny");
  ticket("update", id, "--title", "Changed", "--revision-reason", "scope");
  assert.equal(hook(cmd)?.permissionDecision, "deny");
  assert.equal(hook("git push")?.permissionDecision, "deny");
});

test("another session can resume only after an explicit scoped reply", (t) => {
  const { id, hook, run, db } = fixture(t);
  const cmd = "sdd ticket start " + id;
  hook(cmd);
  run(["ticket", "start", id, "--json"], undefined, true);
  assert.match(hook("touch stock.js", "second")?.permissionDecisionReason, /continue SDD-2/i);
  hook("no", "second", true);
  assert.equal(hook("touch stock.js", "second")?.permissionDecision, "deny");
  hook("yes", "second", true);
  assert.equal(hook("touch stock.test.cjs", "second")?.permissionDecision, "deny");
  assert.equal(hook("touch stock.js", "second")?.permissionDecision, "deny");
  hook("yes", "second", true);
  assert.notEqual(hook("touch stock.js", "second")?.permissionDecision, "deny");
  assert.equal(hook("touch stock.js")?.permissionDecision, "deny");
  assert.equal(db.prepare("select count(*) n from ticket_agent_assignments").get()?.n, 1);
});

for (const location of ["root", "parent"] as const) {
  test(`start from ${location} with both parent and task worktrees`, (t) => {
    const { id, git, run, root, db } = fixture(t, true);
    const tree = (scope: string) => join(root, "source", ".worktrees", `SDD-${scope}`, "inventory");
    for (const scope of ["1", id]) {
      git("worktree", "add", "-qb", `feat/sdd-${scope}-work`, tree(scope), "HEAD");
    }
    const selected = location === "root" ? id : "1";
    writeFileSync(
      join(tree(selected), ".sdd-agent-policy.json"),
      JSON.stringify({
        version: 1,
        tdd: { criterionId: "AC-1", testId: "stock", expectedRedAssertion: "capacity", testFiles: ["stock.test.js"] },
      }),
    );
    const pre = run(["agent-hooks", "dispatch", "--harness", "codex"], {
      session_id: "worker",
      cwd: location === "root" ? root : tree("1"),
      hook_event_name: "PreToolUse",
      tool_name: "mcp__sdd_workspace__ticket_move",
      tool_input: { id: Number(id), status: "in_progress", description: "Start task" },
    });
    assert.notEqual(
      pre.hookSpecificOutput?.permissionDecision,
      "deny",
      `resolve-task-worktree\n${JSON.stringify(pre)}`,
    );
    assert.equal(
      db.prepare("select checkout from ticket_agent_assignments").get()?.checkout,
      `source/.worktrees/SDD-${selected}/inventory`,
    );
    run(["ticket", "start", id, "--json"], undefined, true);
    const edit = run(["agent-hooks", "dispatch", "--harness", "codex"], {
      session_id: "worker",
      cwd: root,
      hook_event_name: "PreToolUse",
      tool_name: "write_file",
      tool_input: { path: join(tree(selected), "stock.js") },
    });
    assert.match(edit.hookSpecificOutput?.permissionDecisionReason, /red-required/i);
  });
}

test("automatic work resolves the actual linked worktree at start and keeps Red mandatory", (t) => {
  const { id, git, run, cwd, db } = fixture(t, true);
  const tree = join(cwd, "..", ".worktrees", "SDD-1", "inventory");
  git("worktree", "add", "-qb", "feat/sdd-1-work", tree, "HEAD");
  writeFileSync(
    join(tree, ".sdd-agent-policy.json"),
    JSON.stringify({
      version: 1,
      tdd: { criterionId: "AC-1", testId: "stock", expectedRedAssertion: "capacity", testFiles: ["stock.test.js"] },
    }),
  );
  const pre = (cmd: string) =>
    run(["agent-hooks", "dispatch", "--harness", "codex"], {
      session_id: "worker",
      hook_event_name: "PreToolUse",
      cwd: join(cwd, "../.."),
      tool_name: "exec_command",
      tool_input: { cmd },
    }).hookSpecificOutput;
  const started = pre("sdd ticket start " + id);
  assert.notEqual(started?.permissionDecision, "deny", JSON.stringify(started));
  assert.equal(
    db.prepare("select checkout from ticket_agent_assignments").get()?.checkout,
    "source/.worktrees/SDD-1/inventory",
  );
  run(["ticket", "start", id, "--json"], undefined, true);
  assert.match(pre("touch " + join(tree, "stock.js")).permissionDecisionReason, /red-required/i);
  assert.notEqual(pre("touch " + join(tree, "stock.test.js"))?.permissionDecision, "deny");
});

test("MCP consumes a single automatic preflight and a managed policy still requires native Red", async (t) => {
  const { id, run, cwd, root, hook } = fixture(t, true);
  writeFileSync(
    join(cwd, ".sdd-agent-policy.json"),
    JSON.stringify({
      version: 1,
      tdd: { criterionId: "AC-1", testId: "stock", expectedRedAssertion: "capacity", testFiles: ["stock.test.js"] },
    }),
  );
  const args = { id: Number(id), status: "in_progress", description: "Start inventory" };
  const pre = run(["agent-hooks", "dispatch", "--harness", "codex"], {
    session_id: "one",
    cwd,
    hook_event_name: "PreToolUse",
    tool_name: "mcp__sdd_workspace__ticket_move",
    tool_input: args,
  });
  assert.notEqual(pre.hookSpecificOutput?.permissionDecision, "deny", JSON.stringify(pre));
  const client = new Client({ name: "auto", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../../sdd/mcp.mjs", import.meta.url)), "--workspace"],
      cwd,
      env: { PATH: process.env.PATH!, SDD_DB: join(root, "db"), SDD_WORKSPACE: root, SDD_AGENT_WORKFLOW: "work" },
    }),
  );
  const move = () => client.callTool({ name: "ticket_move", arguments: args });
  const result = await move();
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  assert.equal((await move()).isError, true);
  assert.match(hook("touch stock.js").permissionDecisionReason, /red-required/i);
});

test("missing TDD policy offers only scoped local work on consent without fabricating managed execution", (t) => {
  const { id, hook, db, ticket } = fixture(t, true);
  const question = hook("touch stock.js");
  assert.match(question.permissionDecisionReason, /continue SDD-2/i);
  hook("tiếp tục", "one", true);
  const local = hook("touch stock.js");
  assert.notEqual(local.permissionDecision, "deny");
  assert.match(local.additionalContext, /local-only/);
  assert.equal(hook("touch other.js").permissionDecision, "deny");
  assert.equal(hook("git push").permissionDecision, "deny");
  assert.equal(db.prepare("select count(*) n from ticket_executions").get()?.n, 0);
  assert.equal(ticket("get", id).status, "ready_to_implement");
});

test("automatic review pins the configured native verifier and does not approve delivery", (t) => {
  const { id, hook, run, cwd, git, db } = fixture(t, false, [process.execPath, "--test", "stock.test.cjs"]);
  writeFileSync(
    join(cwd, "stock.test.cjs"),
    'const test=require("node:test");test("stock",()=>require("node:assert/strict").match(require("node:fs").readFileSync("stock.js","utf8"),/stock=1/))',
  );
  git("add", "stock.test.cjs");
  git("commit", "-qm", "test");
  for (const command of ["start", "verify"]) {
    const pre = hook("sdd ticket " + command + " " + id);
    assert.notEqual(pre?.permissionDecision, "deny", JSON.stringify(pre));
    const result = run(["ticket", command, id, "--json"], undefined, true);
    if (command === "verify") assert.equal(result.passed, true);
  }
  assert.equal(db.prepare("select count(*) n from ticket_agent_assignments").get()?.n, 2);
  assert.equal(hook("git push")?.permissionDecision, "deny");
});

test("assignment ownership is leased by harness and session and stale leases never block a takeover", (t) => {
  const { id, hook, run, db } = fixture(t);
  assert.notEqual(hook("sdd ticket start " + id)?.permissionDecision, "deny");
  run(["ticket", "start", id, "--json"], undefined, true);
  const leaseStart = hook("touch stock.js", "codex-1");
  assert.match(leaseStart?.permissionDecisionReason ?? "", /continue SDD-2/i);
  assert.notEqual(hook("touch stock.js", "one")?.permissionDecision, "deny");
  const active = hook("touch stock.js", "claude-1");
  assert.match(active?.permissionDecisionReason ?? "", /continue SDD-2/i);
  db.prepare("UPDATE runtime_auto_assignments SET lease_expires=?").run(Date.now() - 1);
  assert.notEqual(hook("touch stock.js", "claude-1")?.permissionDecision, "deny");
  const row = db.prepare("SELECT agent_type,session_id,lease_expires FROM runtime_auto_assignments").get();
  assert.deepEqual([row?.agent_type, row?.session_id], ["codex", "claude-1"]);
  assert.ok(Number(row?.lease_expires) > Date.now());
  run(["agent-hooks", "dispatch", "--harness", "codex"], {
    session_id: "claude-1",
    hook_event_name: "SessionEnd",
  });
  assert.ok(
    Number(db.prepare("SELECT lease_expires FROM runtime_auto_assignments").get()?.lease_expires) <= Date.now(),
  );
  assert.notEqual(hook("touch stock.js", "copilot-1")?.permissionDecision, "deny");
});

test("an old assignment row without an automatic lease is claimed by the current harness", (t) => {
  const { id, hook, run, db } = fixture(t);
  assert.notEqual(hook("sdd ticket start " + id)?.permissionDecision, "deny");
  db.prepare("DELETE FROM runtime_auto_assignments").run();
  assert.notEqual(hook("sdd ticket start " + id, "codex-restarted")?.permissionDecision, "deny");
  run(["ticket", "start", id, "--json"], undefined, true);
  const restarted = hook("touch stock.js", "codex-restarted");
  assert.notEqual(
    restarted?.permissionDecision,
    "deny",
    JSON.stringify(restarted) +
      " logs=" +
      JSON.stringify(db.prepare("select * from runtime_logs order by id desc limit 3").all()),
  );
  const row = db.prepare("SELECT agent_type,session_id,lease_expires FROM runtime_auto_assignments").get();
  assert.deepEqual([row?.agent_type, row?.session_id], ["codex", "codex-restarted"]);
  assert.ok(Number(row?.lease_expires) > Date.now());
});
