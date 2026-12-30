import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
function fixture(
  t: TestContext,
  managed = false,
  verifier?: string[],
  approved = true,
  testFile?: string,
  planCommand?: string[],
) {
  const tdd = testFile
    ? `\n\n\`\`\`sdd-tdd\n${JSON.stringify({ criterionId: "AC-1", testId: "stock", expectedRedAssertion: "capacity", testFiles: [testFile], command: planCommand })}\n\`\`\``
    : "";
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
      "- [ ] Update `stock.js` and `stock.test.cjs`" + tdd,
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
  if (approved) ticket("approve", id);
  const hook = (command: string, session_id = "one", prompt = false) =>
    run(["agent-hooks", "dispatch", "--harness", "codex"], {
      session_id,
      cwd,
      hook_event_name: prompt ? "UserPromptSubmit" : "PreToolUse",
      ...(prompt ? { prompt: command } : { tool_name: "exec_command", tool_input: { cmd: command } }),
    }).hookSpecificOutput;
  const db = new DatabaseSync(env.SDD_DB);
  t.after(() => db.close());
  const receipt = (text: string, session = "one") => JSON.parse(hook(text, session, true).additionalContext).reply_id;
  const decide = (text: string, session = "one", decision = "confirm") =>
    hook(`sdd agent-hooks decide ${receipt(text, session)} ${decision}`, session);
  return { ticket, git, hook, receipt, decide, db, cwd, id, run, root };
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

test("one plan confirmation permits repeated in-scope edits without an agent policy", (t) => {
  const { id, hook, decide, cwd, db } = fixture(t, true, undefined, false);
  assert.notEqual(hook("cat stock.js")?.permissionDecision, "deny");
  const command = "touch stock.js";
  assert.match(hook(command)?.permissionDecisionReason, /approve.*v1/i);
  assert.notEqual(decide("Tôi duyệt kế hoạch này, triển khai nhé.")?.permissionDecision, "deny");
  assert.notEqual(hook(command)?.permissionDecision, "deny");
  writeFileSync(join(cwd, "stock.js"), "export const stock=2");
  assert.notEqual(hook("touch stock.test.cjs")?.permissionDecision, "deny");
  assert.equal(db.prepare("select count(*) n from runtime_continuations").get()?.n, 0);
  assert.equal(hook("touch other.js")?.permissionDecision, "deny");
  assert.equal(hook("git push")?.permissionDecision, "deny");
  assert.equal(existsSync(join(cwd, ".sdd-agent-policy.json")), false);
});

test("first scoped edit starts an approved assignment after start preflight alone", (t) => {
  const { id, hook, ticket, cwd } = fixture(t, true);
  writeFileSync(join(cwd, ".sdd-agent-policy.json"), "malformed and ignored");
  assert.notEqual(hook(`sdd ticket start ${id}`)?.permissionDecision, "deny");
  assert.equal(hook("touch other.js")?.permissionDecision, "deny");
  assert.equal(ticket("get", id).status, "ready_to_implement");
  assert.notEqual(hook("touch stock.js")?.permissionDecision, "deny");
  assert.equal(ticket("get", id).status, "in_progress");
});

test("approval rejects an incomplete native TDD declaration", (t) => {
  const { id, ticket } = fixture(t, false, undefined, false);
  ticket(
    "update",
    id,
    "--execution-plan",
    "- [ ] Update `stock.js`\n\n```sdd-tdd\n{}\n```",
    "--revision-reason",
    "Declare native TDD inputs",
  );
  assert.throws(() => ticket("approve", id), /Invalid ticket plan sdd-tdd input/);
  assert.equal(ticket("get", id).user_reviewed, false);
});

test("manual move leaves managed execution ready until the agent starts it", (t) => {
  const { id, db, cwd, hook, run, ticket } = fixture(t, true, undefined, true, "stock.test.cjs");
  const move = ["ticket", "move", id, "--status", "in_progress", "--json"];
  const stage = () => db.prepare("select stage from ticket_executions where ticket_id=?").get(id)?.stage;
  assert.equal(ticket("get", id).status, "ready_to_implement");
  assert.throws(() => run(move, undefined, true), /assignment/i);
  assert.equal(run(move).status, "in_progress");
  assert.equal(db.prepare("select count(*) n from ticket_agent_assignments").get()?.n, 0);
  assert.equal(stage(), undefined);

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
  const { hook, decide, cwd, git, ticket, id } = fixture(t);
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
  assert.notEqual(decide("The extra staged files belong in this commit too.")?.permissionDecision, "deny");
  assert.notEqual(hook(cmd)?.permissionDecision, "deny");
  assert.equal(hook(cmd)?.permissionDecision, "deny");
  decide("Include those files in this local commit.");
  writeFileSync(join(cwd, "extra.js"), "other");
  git("add", "extra.js");
  assert.equal(hook(cmd)?.permissionDecision, "deny");
  ticket("update", id, "--title", "Changed", "--revision-reason", "scope");
  assert.equal(hook(cmd)?.permissionDecision, "deny");
  assert.equal(hook("git push")?.permissionDecision, "deny");
});

test("another session can resume only after an explicit scoped reply", (t) => {
  const { id, hook, decide, run, db } = fixture(t);
  const cmd = "sdd ticket start " + id;
  hook(cmd);
  run(["ticket", "start", id, "--json"], undefined, true);
  assert.match(hook("touch stock.js", "second")?.permissionDecisionReason, /continue SDD-2/i);
  assert.notEqual(decide("Leave it with the other agent for now.", "second", "decline")?.permissionDecision, "deny");
  assert.equal(hook("touch stock.js", "second")?.permissionDecision, "deny");
  decide("You can take over this assignment.", "second");
  assert.equal(hook("touch stock.test.cjs", "second")?.permissionDecision, "deny");
  assert.equal(hook("touch stock.js", "second")?.permissionDecision, "deny");
  assert.notEqual(decide("Take over and make that edit.", "second")?.permissionDecision, "deny");
  assert.notEqual(hook("touch stock.js", "second")?.permissionDecision, "deny");
  assert.equal(hook("touch stock.js")?.permissionDecision, "deny");
  assert.equal(db.prepare("select count(*) n from ticket_agent_assignments").get()?.n, 1);
});

for (const location of ["root", "parent"] as const) {
  test(`start from ${location} with both parent and task worktrees`, (t) => {
    const { id, git, run, root, db } = fixture(t, true, undefined, true, "stock.test.js");
    const tree = (scope: string) => join(root, "source", ".worktrees", `SDD-${scope}`, "inventory");
    for (const scope of ["1", id]) {
      git("worktree", "add", "-qb", `feat/sdd-${scope}-work`, tree(scope), "HEAD");
    }
    const selected = location === "root" ? id : "1";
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
  const { id, git, run, cwd, db } = fixture(t, true, undefined, true, "stock.test.js");
  const tree = join(cwd, "..", ".worktrees", "SDD-1", "inventory");
  git("worktree", "add", "-qb", "feat/sdd-1-work", tree, "HEAD");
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

test("MCP consumes a single automatic preflight and the approved plan still requires native Red", async (t) => {
  const { id, run, cwd, root, hook } = fixture(t, true, undefined, true, "stock.test.js");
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

test("an unapproved managed task starts only after consent to its current plan and retry of the same action", (t) => {
  const { id, hook, decide, db, ticket, run, cwd } = fixture(t, true, undefined, false, "stock.test.cjs");
  const command = `sdd ticket start ${id}`;
  const approvals = () => db.prepare("select count(*) n from ticket_events where type='ticket.approved'").get()?.n;
  assert.equal(hook(`sdd ticket approve ${id}`)?.permissionDecision, "deny");
  assert.match(hook(command)?.permissionDecisionReason, /approve.*SDD-2.*v1/i);
  hook("Có, tiếp tục nhé!", "other", true);
  assert.equal(hook(command)?.permissionDecision, "deny");
  hook("Có, nhưng chưa duyệt kế hoạch", "one", true);
  assert.equal(hook(command)?.permissionDecision, "deny");
  decide("Only the other task is approved.", "one", "decline");
  assert.equal(hook(command)?.permissionDecision, "deny");
  assert.equal(approvals(), 0);
  assert.notEqual(
    decide("Phương án này ổn rồi, triển khai theo nội dung đã trình bày nhé.")?.permissionDecision,
    "deny",
  );
  assert.notEqual(hook(command)?.permissionDecision, "deny");
  assert.equal(approvals(), 1);
  assert.equal(ticket("get", id).status, "ready_to_implement");
  assert.equal(run(["ticket", "start", id, "--json"], undefined, true).status, "in_progress");
  assert.match(hook("touch stock.js")?.permissionDecisionReason, /red-required/i);
  assert.equal(approvals(), 1);
});

test("confirming a draft plan cannot authorize a changed plan or a different action", (t) => {
  const { id, hook, decide, ticket, run } = fixture(t, true, undefined, false);
  const command = `sdd ticket start ${id}`;
  assert.match(hook(command)?.permissionDecisionReason, /approve.*v1/i);
  decide("Please go ahead.");
  assert.equal(hook(`sdd ticket move ${id} --status in_progress`)?.permissionDecision, "deny");
  assert.equal(ticket("get", id).user_reviewed, false);
  hook(command);
  decide("I approve the plan.");
  ticket("update", id, "--execution-plan", "- [ ] Revise `stock.js`", "--revision-reason", "Revised scope");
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
    true,
  );
  assert.match(hook(command)?.permissionDecisionReason, /approve.*v2/i);
  assert.equal(ticket("get", id).user_reviewed, false);
});

test("takeover receipts are fresh and native-harness bound", (t) => {
  const { id, hook, db, ticket, cwd, run } = fixture(t, true);
  assert.notEqual(hook(`sdd ticket start ${id}`, "initial")?.permissionDecision, "deny");
  run(["ticket", "start", id, "--json"], undefined, true);
  const question = hook("touch stock.js");
  assert.match(question.permissionDecisionReason, /continue SDD-2/i);
  const noReply = "sdd agent-hooks decide 00000000-0000-0000-0000-000000000000 confirm";
  assert.equal(hook(noReply)?.permissionDecision, "deny");
  const expired = JSON.parse(hook("Make the local edit.", "one", true).additionalContext).reply_id;
  db.prepare("update runtime_continuations set expires = ?").run(Date.now() - 1);
  assert.equal(hook(`sdd agent-hooks decide ${expired} confirm`)?.permissionDecision, "deny");
  assert.equal(hook("touch stock.js")?.permissionDecision, "deny");
  const stale = JSON.parse(hook("Does this change go to production?", "one", true).additionalContext).reply_id;
  const reply = JSON.parse(hook("Cứ làm phần sửa này, chưa cần triển khai gì khác.", "one", true).additionalContext);
  assert.equal(reply.ticket_id, Number(id));
  assert.match(reply.question, /owns this assignment/i);
  const decision = `sdd agent-hooks decide ${reply.reply_id} confirm`;
  assert.equal(hook(`sdd agent-hooks decide ${stale} confirm`)?.permissionDecision, "deny");
  assert.equal(hook(decision, "other")?.permissionDecision, "deny");
  assert.equal(hook(`${decision} && git push`)?.permissionDecision, "deny");
  assert.notEqual(hook(decision)?.permissionDecision, "deny");
  assert.equal(hook(decision)?.permissionDecision, "deny");
  const local = hook("touch stock.js");
  assert.notEqual(local.permissionDecision, "deny");
  assert.notEqual(hook("touch stock.test.cjs")?.permissionDecision, "deny");
  assert.equal(hook("touch other.js").permissionDecision, "deny");
  assert.equal(hook("git push").permissionDecision, "deny");
  assert.equal(db.prepare("select count(*) n from ticket_executions").get()?.n, 1);
  assert.equal(ticket("get", id).status, "in_progress");

  const copilot = (event: string, fields: object) =>
    run(["agent-hooks", "dispatch", "--harness", "copilot", "--event", event], { sessionId: "one", cwd, ...fields });
  const shell = (command: string) => copilot("preToolUse", { toolName: "shell", toolArgs: { command } });
  assert.equal(shell("touch stock.js").permissionDecision, "deny");
  const transformedPrompt = "Juste la modification locale, sans publication.";
  const updated = copilot("userPromptTransformed", { transformedPrompt }).modifiedTransformedPrompt;
  assert.ok(updated.startsWith(`${transformedPrompt}\n\n`));
  const copilotDecision = `pnpm sdd agent-hooks decide ${JSON.parse(updated.slice(transformedPrompt.length)).reply_id} confirm`;
  assert.equal(hook(copilotDecision)?.permissionDecision, "deny");
  assert.notEqual(shell(copilotDecision).permissionDecision, "deny");
  assert.notEqual(shell("touch stock.js")?.permissionDecision, "deny");
});

test("Antigravity can retry an ambiguous root write in the explicit linked worktree", (t) => {
  const { id, git, run, root, db, ticket } = fixture(t, true);
  const tree = join(root, "source", ".worktrees", `SDD-${id}`, "inventory");
  git("worktree", "add", "-qb", `feat/sdd-${id}-inventory`, tree, "HEAD");
  ticket("move", id, "--status", "in_progress");
  const dispatch = (event: object) =>
    run(["agent-hooks", "dispatch", "--harness", "antigravity"], { conversationId: "worker", cwd: root, ...event });
  const write = (path?: string) =>
    dispatch({ hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { TargetFile: path } } });
  const ambiguous = write("stock.js");
  assert.equal(ambiguous.decision, "deny");
  assert.match(ambiguous.reason, /retry.*absolute.*checkout/i);
  assert.match(write().reason, /provide.*absolute.*checkout/i);

  const destination = join(tree, "stock.js");
  const nativeEdit = (name: string, args: object) =>
    dispatch({ hookEventName: "PreToolUse", toolCall: { name, args } });
  const decide = (lastUserInput: string) => {
    const prompt = dispatch({ hookEventName: "PreInvocation", invocationNum: 0, lastUserInput });
    const { reply_id } = JSON.parse(prompt.injectSteps[0].systemMessage.systemMessage);
    assert.deepEqual(dispatch({ hookEventName: "PreInvocation", invocationNum: 1, lastUserInput }), {});
    assert.notEqual(
      nativeEdit("run_command", { CommandLine: `pnpm sdd agent-hooks decide ${reply_id} confirm` }).decision,
      "deny",
    );
  };
  const writePath = (Path: string) => nativeEdit("write_file", { Path, Content: "fixture", Overwrite: true });
  dispatch({ hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: `Resume SDD-${id}` });
  const allowed = writePath(destination);
  assert.notEqual(allowed.decision, "deny", JSON.stringify(allowed));
  assert.notEqual(writePath(destination).decision, "deny");
  assert.notEqual(
    nativeEdit("edit_file", { Path: destination, Edits: [{ Target: "before", Replacement: "after" }] }).decision,
    "deny",
  );
  assert.match(nativeEdit("edit_file", { Path: join(tree, "other.js") }).reason, /assigned paths/i);
  assert.match(
    nativeEdit("write_file", { Path: join(tree, "other.js"), TargetFile: destination }).reason,
    /provide.*absolute/i,
  );
  assert.equal(db.prepare("select count(*) n from ticket_agent_assignments").get()?.n, 1);
  assert.equal(db.prepare("select count(*) n from ticket_executions").get()?.n, 1);
  assert.equal(ticket("get", id).status, "in_progress");

  ticket("update", id, "--title", "Updated inventory stock");
  const unapproved = writePath(destination);
  assert.equal(unapproved.decision, "deny");
  assert.match(unapproved.reason, /load current graph and tracked-source planning context/i);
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
    true,
  );
  assert.match(writePath(destination).reason, new RegExp(`approve SDD-${id} v1`, "i"));
  decide("I approve the plan.");
  assert.notEqual(writePath(destination).decision, "deny");
  assert.equal(ticket("get", id).user_reviewed, true);
  assert.notEqual(writePath(destination).decision, "deny");
});

test("automatic native review pins the approved plan command ahead of the environment", (t) => {
  const command = [process.execPath, "--test", "stock.test.cjs"];
  const { id, hook, run, db } = fixture(t, true, [process.execPath, "--version"], true, "stock.test.cjs", command);
  assert.notEqual(hook("sdd ticket start " + id)?.permissionDecision, "deny");
  run(["ticket", "start", id, "--json"], undefined, true);
  const probe = hook(`sdd tdd-check --ticket ${id} --phase red --input /tmp/snapshots.json`);
  assert.notEqual(probe?.permissionDecision, "deny", JSON.stringify(probe));
  assert.equal(
    db.prepare("SELECT verifier_command FROM ticket_agent_assignments WHERE role = 'review'").get()?.verifier_command,
    JSON.stringify(command),
  );
});

test("automatic review uses the configured verifier and delivery still requires human review", (t) => {
  const { id, hook, run, ticket, cwd, git, db } = fixture(t, false, [process.execPath, "--test", "stock.test.cjs"]);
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
  const request = ["ticket", "local-review", id, "--status", "requested"];
  const description = "Review stock.test.cjs and its passing native test";
  assert.notEqual(hook(`sdd ${request.join(" ")} --description "${description}"`)?.permissionDecision, "deny");
  const review = run([...request, "--description", description, "--json"], undefined, true);
  assert.equal(review.status, "in_review");
  assert.equal(hook("git push")?.permissionDecision, "deny");
  const confirmation = [
    "local-review",
    id,
    "--status",
    "confirmed",
    "--verification-event-id",
    String(review.verification_event_id),
  ];
  assert.equal(hook(`sdd ticket ${confirmation.join(" ")}`)?.permissionDecision, "deny");
  assert.equal(ticket(...confirmation).status, "ready_to_deliver");
  const publish = hook("git push");
  assert.notEqual(publish?.permissionDecision, "deny", JSON.stringify(publish));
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
