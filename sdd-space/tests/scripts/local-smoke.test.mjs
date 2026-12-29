import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { io } from "socket.io-client";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
const mcp = fileURLToPath(new URL("../../sdd/mcp.mjs", import.meta.url));

async function assertPrivatePosixMode(path) {
  // Windows stat modes do not represent the file's ACL.
  if (process.platform !== "win32") {
    assert.equal((await stat(path)).mode & 0o077, 0);
  }
}

function request(url, options = {}) {
  // Synchronous CLI calls can outlive the server's idle keep-alive timeout.
  const headers = new Headers(options.headers);
  headers.set("Connection", "close");
  return fetch(url, { ...options, headers });
}

function localServer(t, workspace, env) {
  const server = spawn(process.execPath, [cli, "serve", "--host", "127.0.0.1", "--port", "0"], {
    cwd: workspace,
    env,
  });
  const closed = new Promise((resolve) => server.once("close", resolve));
  let output = "";
  server.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const ready = new Promise((resolve, reject) => {
    server.stdout.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/SDD Space running at (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) resolve(match[1]);
    });
    server.once("error", reject);
    server.once("close", () => reject(new Error(output)));
    t.signal.addEventListener("abort", () => reject(t.signal.reason), { once: true });
  });
  return {
    ready,
    stop() {
      server.kill();
      return closed;
    },
  };
}

test("managed prompt intake provides compact candidates without binding inferred scope", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "sdd-hook-intake-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: workspace,
    SDD_WORKSPACE: workspace,
    SDD_AGENT_WORKFLOW: "work",
    NODE_NO_WARNINGS: "1",
  };
  const run = (args, options = {}) =>
    execFileSync(process.execPath, [cli, ...args], { cwd: workspace, env, encoding: "utf8", ...options });
  const group = JSON.parse(run(["ticket", "create", "--title", "Margin", "--type", "group", "--json"]));
  const feature = JSON.parse(
    run([
      "ticket",
      "create",
      "--title",
      "Margin public blog homepage",
      "--type",
      "feature",
      "--parent-id",
      String(group.id),
      "--json",
    ]),
  );
  const intake = (prompt) => {
    const output = JSON.parse(
      run(["agent-hooks", "dispatch", "--harness", "codex"], {
        input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt }),
      }),
    ).hookSpecificOutput.additionalContext;
    assert.ok(Buffer.byteLength(output) <= 4096);
    return JSON.parse(output);
  };
  const inferred = intake("Build the public blog homepage");
  assert.deepEqual(inferred.decision, { version: 1, stage: "scope-pending", action: "confirm-scope" });
  assert.equal(inferred.ticket_id, undefined);
  assert.equal(inferred.context, undefined);
  assert.ok(inferred.candidates.some(({ id }) => id === feature.id));

  const empty = intake("zxq-bridge-perturbation-8197");
  assert.deepEqual(empty.decision, { version: 1, stage: "scope-pending", action: "request-scope" });
  assert.deepEqual(empty.candidates, []);
  assert.equal(empty.ticket_id, undefined);

  const references = Array.from({ length: 400 }, (_, index) => `SDD-${9_000_000 + index}`);
  const ambiguous = intake(`Check ${references.join(" ")}`);
  assert.deepEqual(ambiguous.decision, inferred.decision);
  assert.equal(ambiguous.candidate_count, references.length);
  assert.deepEqual(
    ambiguous.candidates.map(({ id }) => id),
    [9_000_000, 9_000_001, 9_000_002, 9_000_003, 9_000_004],
  );
  assert.equal(ambiguous.ticket_id, undefined);
});

test("managed intake recovers and confirms only the selected scope across processes", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "sdd-intake-recovery-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: workspace, SDD_WORKSPACE: workspace, NODE_NO_WARNINGS: "1" };
  const run = (args, options = {}) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: workspace, env, encoding: "utf8", ...options });
  const json = (args, options) => {
    const result = run(args, options);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const group = json(["ticket", "create", "--title", "Margin", "--type", "group", "--json"]);
  const feature = (title) =>
    json(["ticket", "create", "--title", title, "--type", "feature", "--parent-id", String(group.id), "--json"]);
  const blog = feature("Margin blog homepage");
  const archive = feature("Margin archive search");
  const work = { env: { ...env, SDD_AGENT_WORKFLOW: "work" } };
  const intake = (prompt) =>
    JSON.parse(
      json(["agent-hooks", "dispatch", "--harness", "codex"], {
        ...work,
        input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt }),
      }).hookSpecificOutput.additionalContext,
    );
  const first = intake("Build the Margin blog homepage");
  const second = intake("Build the Margin archive search");
  assert.match(first.intake_id ?? "", /^[a-f0-9-]{36}$/, "RH-04: pending intake must have a durable handle");
  assert.notEqual(first.intake_id, second.intake_id);
  const resume = ({ intake_id }) => json(["agent-intake", "resume", intake_id], work);
  assert.deepEqual(resume(first), first);
  assert.deepEqual(resume(second), second);

  const confirm = (id) => ["agent-intake", "confirm", first.intake_id, String(id)];
  assert.match(run(confirm(blog.id), work).stderr, /local user/);
  assert.match(run(confirm(999999)).stderr, /candidate/);
  assert.deepEqual(resume(first), first);
  const confirmed = json(confirm(blog.id));
  assert.equal(confirmed.decision.stage, "scope-confirmed");
  assert.deepEqual(confirmed.scope, { id: blog.id, type: "feature" });
  assert.equal(confirmed.ticket_id, undefined);
  assert.deepEqual(resume(first), confirmed);
  assert.deepEqual(json(confirm(blog.id)), confirmed);
  assert.match(run(confirm(archive.id)).stderr, /already confirmed/);
  assert.deepEqual(resume(second), second);
});

test("workspace MCP shares tickets with the CLI and keeps human review gates", { timeout: 60_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "sdd-ticket-mcp-"));
  const env = { ...process.env, SDD_WORKSPACE: workspace, SDD_DB: join(workspace, "workspace.sqlite") };
  const client = new Client({ name: "workspace-smoke", version: "1.0.0" });
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
  const gitRoot = join(workspace, "code");
  execFileSync("git", ["init", "-q", gitRoot]);
  execFileSync(
    "git",
    ["-c", "user.name=SDD", "-c", "user.email=sdd@example.test", "commit", "--allow-empty", "-qm", "Smoke candidate"],
    { cwd: gitRoot },
  );
  const run = (...args) =>
    JSON.parse(execFileSync(process.execPath, [cli, "ticket", ...args, "--json"], { cwd: gitRoot, env }));
  const workflowDir = join(workspace, ".agents", "workflows");
  await mkdir(workflowDir, { recursive: true });
  await Promise.all(
    ["task-planning", "task-implementation", "clarification"].map((name) =>
      copyFile(new URL(`../../../.agents/workflows/${name}.md`, import.meta.url), join(workflowDir, `${name}.md`)),
    ),
  );
  const parent = run("create", "--type", "group", "--title", "Shared MCP parent");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--no-warnings=ExperimentalWarning", mcp, "--workspace"],
    cwd: workspace,
    env,
  });
  await assert.doesNotReject(client.connect(transport), "workspace MCP mode must accept stdio clients");
  const { tools } = await client.listTools();
  assert.ok(tools.some(({ name, annotations }) => name === "ticket_create" && !annotations.readOnlyHint));
  assert.ok(!tools.some(({ name }) => /approve|confirm|delete|plan_changes|request_changes/.test(name)));
  const call = (name, args) => client.callTool({ name, arguments: args });
  const get = async (name, args) => {
    const result = await call(name, args);
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  };

  const title = "Keep workspace events visible";
  const task = await get("ticket_create", { title, type: "task", parent_id: parent.id });
  const compact = await get("ticket_knowledge_search", { id: task.id, query: "workspace", view: "current" });
  assert.equal(compact.heads[0].id, task.id);
  assert.equal(compact.check.state, "clear");
  assert.ok(tools.some((t) => t.name === "ticket_conflict_assess"));
  assert.ok(!tools.some((t) => t.name === "ticket_conflict_resolve"));
  const specification = "@not-a-file.md\n\nUse workspace events.";
  await get("ticket_update", { id: task.id, specification, execution_plan: "- [ ] Check the event stream" });
  assert.equal(run("get", task.id).specification, specification);
  assert.equal((await get("ticket_search", { query: `SDD-${task.id}` })).results[0].ticket.title, title);
  const ticket = await get("ticket_get", { id: task.id });
  assert.equal(ticket.parent.id, parent.id);
  assert.equal((await get("workspace_workflow_get", { name: ticket.workflow.name })).name, ticket.workflow.name);

  // Slim ticket_list drops heavy blobs while keeping metadata; ticket_brief returns 5-layer budgeted pack.
  const listed = await get("ticket_list", { type: "task" });
  const listedTask = listed.find((item) => item.id === task.id);
  assert.equal(listedTask.specification, undefined);
  assert.equal(listedTask.execution_plan, undefined);
  const brief = await get("ticket_brief", { id: task.id, max_bytes: 16 * 1024 });
  assert.equal(brief.gates.workflow_stage !== undefined, true);
  assert.equal(brief.current_task.id, task.id);
  assert.ok(brief.manifest.used_bytes <= 16 * 1024);
  const graph = await get("ticket_graph", { id: task.id });
  assert.ok(graph.ticket_ids.includes(task.id));
  assert.ok(!tools.some(({ name }) => name === "workflow_status"));
  const bh = await get("ticket_branch_history", { id: task.id, depth: 2 });
  assert.ok(bh.branch_ticket_ids.includes(parent.id));
  assert.ok(bh.branch_ticket_ids.includes(task.id));

  const move = (status, extra) => ({ id: task.id, status, description: `Move to ${status}`, ...extra });
  assert.equal((await call("ticket_move", move("in_progress"))).isError, true);
  assert.equal((await call("ticket_move", move("in_progress", { workflow: "clarification" }))).isError, true);
  const closed = await get("ticket_move", move("closed"));
  assert.equal(closed.status, "closed");
  assert.equal(closed.user_reviewed, false);
  assert.equal(closed.local_review, "pending");
  assert.equal(closed.events.at(-1).type, "ticket.closed");
  assert.equal((await get("ticket_move", move("open"))).status, "open");
  assert.equal((await call("ticket_update", { id: task.id, type: "group", user_reviewed: true })).isError, true);
  assert.equal(run("get", task.id).status, "open");
  run("approve", task.id);
  assert.equal((await get("ticket_move", move("closed"))).status, "closed");
  assert.equal(run("get", task.id).local_review, "pending");
  await get("ticket_move", move("open"));
  const pr = { id: task.id, pr_status: "open", description: "Record delivery" };
  assert.equal((await call("ticket_pr", pr)).isError, true, "planning cannot record delivery before local review");
  assert.equal((await call("ticket_move", move("in_progress", { workflow: "clarification" }))).isError, true);
  assert.equal(
    (await get("ticket_move", move("in_progress", { workflow: "task-implementation" }))).status,
    "in_progress",
  );
  assert.equal((await get("ticket_move", move("in_review"))).status, "in_review");
  await get("ticket_move", move("in_progress"));
  assert.match((await call("ticket_pr", pr)).content[0].text, /local review/i);
  assert.equal(
    (await get("ticket_progress_log", { id: task.id, step: 1, step_status: "completed", description: "Checked" }))
      .progress_percent,
    100,
  );
  const question = { id: task.id, category: "requirement", questions: "- Which result should be displayed?" };
  assert.equal((await get("ticket_questions", { ...question, dry_run: true })).ok, true);
  assert.equal(run("get", task.id).status, "in_progress");
  assert.equal((await get("ticket_questions", question)).status, "hold");
  await get("ticket_answer_question", {
    id: task.id,
    category: question.category,
    question: 1,
    answer: "Show the current result.",
    respondent: "Product Owner",
  });
  const answered = run("get", task.id);
  assert.match(answered.open_questions, /Answer \(Product Owner\):\*\* Show the current result\./);
  assert.equal(answered.events.at(-1).type, "ticket.question_answered");
  assert.equal(answered.events.at(-1).actor, "agent");

  // PV-6: answered question surfaces as pending feedback in ticket_get & workflow.reason,
  // and revising the plan via MCP links it into v2 in plan_history.
  const beforeReplan = await get("ticket_get", { id: task.id });
  assert.equal(beforeReplan.pending_feedback_count, 1);
  assert.match(beforeReplan.workflow.reason, /pending feedback/i);
  const replanned = await get("ticket_update", {
    id: task.id,
    execution_plan: "- [ ] Check the event stream\n- [ ] Show the current result",
  });
  assert.equal(replanned.plan_version, 2);
  assert.equal(replanned.pending_feedback_count, 0);
  assert.equal(replanned.plan_history.length, 2);
  assert.equal(replanned.plan_history[1].reasons[0].type, "ticket.question_answered");
  assert.match(replanned.plan_history[1].reasons[0].text, /Show the current result/);

  // Re-plan v3 without feedback must fail unless revision_reason is supplied.
  assert.equal(
    (await call("ticket_update", { id: task.id, execution_plan: "- [ ] Unexplained change" })).isError,
    true,
  );
  const withRationale = await get("ticket_update", {
    id: task.id,
    execution_plan: "- [ ] Check the event stream\n- [ ] Handle empty state",
    revision_reason: "Empty state required by error path review",
  });
  assert.equal(withRationale.plan_version, 3);
  assert.match(withRationale.latest_revision_reason, /Empty state required/);

  // PV-5: CLI request-changes invalidates approval, records ticket.plan_changes_requested,
  // and shows up as pending feedback for the next version.
  run("approve", task.id);
  assert.equal(run("get", task.id).user_reviewed, true);
  const changesRequested = run("request-changes", task.id, "--comment", "Add rollback step before shipping");
  assert.equal(changesRequested.user_reviewed, false);
  assert.equal(changesRequested.pending_feedback_count, 1);
  assert.equal(changesRequested.events.at(-1).type, "ticket.plan_changes_requested");
  const afterRequest = await get("ticket_get", { id: task.id });
  assert.match(afterRequest.workflow.reason, /Add rollback step/);
  const v4 = await get("ticket_update", {
    id: task.id,
    execution_plan: "- [ ] Check the event stream\n- [ ] Rollback guard",
  });
  assert.equal(v4.plan_version, 4);
  assert.equal(v4.plan_history[3].reasons[0].type, "ticket.plan_changes_requested");
  run("approve", task.id);
  assert.equal(
    (await get("ticket_move", move("in_progress", { workflow: "task-implementation" }))).status,
    "in_progress",
  );
  assert.equal(
    (await call("ticket_request_review", { id: task.id, status: "confirmed", description: "Checked" })).isError,
    true,
  );
  const proof = run("verify", task.id, "--command", JSON.stringify([process.execPath, "-e", "process.exit(0)"]));
  assert.equal(proof.passed, true);
  const candidate = (await get("ticket_get", { id: task.id })).local_review_candidate;
  assert.deepEqual(candidate, {
    verification_event_id: proof.event_id,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: gitRoot, encoding: "utf8" }).trim(),
  });
  assert.throws(
    () =>
      run(
        "local-review",
        task.id,
        "--status",
        "requested",
        "--verification-event-id",
        String(proof.event_id + 1),
        "--description",
        "Stale candidate",
      ),
    /verification changed/,
  );
  assert.equal((await get("ticket_get", { id: task.id })).local_review, "pending");
  const requested = await get("ticket_request_review", { id: task.id, description: "Smoke test passed" });
  assert.equal(requested.status, "in_review", "request-enters-review");
  assert.equal(requested.local_review, "requested");
  assert.equal(requested.review_path, `/tickets/${task.id}`);
  assert.equal((await get("ticket_get", { id: task.id })).local_review_candidate, null);
  assert.equal((await call("ticket_move", move("ready_to_deliver"))).isError, true);
  const confirmed = run(
    "local-review",
    task.id,
    "--status",
    "confirmed",
    "--verification-event-id",
    String(proof.event_id),
  );
  assert.equal(confirmed.status, "ready_to_deliver");
  assert.equal((await get("ticket_move", move("in_review"))).status, "ready_to_deliver");
  const persisted = run("get", task.id);
  assert.equal(persisted.status, "ready_to_deliver");

  const refreshedProof = run(
    "verify",
    task.id,
    "--command",
    JSON.stringify([process.execPath, "-e", "process.exit(0)"]),
  );
  const humanRequest = run(
    "local-review",
    task.id,
    "--status",
    "requested",
    "--verification-event-id",
    String(refreshedProof.event_id),
    "--actor",
    "user",
    "--description",
    "Inspect the verified candidate",
  );
  assert.equal(humanRequest.local_review, "requested");
  assert.equal(humanRequest.review_verification_event_id, refreshedProof.event_id);
  assert.equal(humanRequest.status, "in_review");
  const changes = run(
    "local-review",
    task.id,
    "--status",
    "changes_requested",
    "--verification-event-id",
    String(refreshedProof.event_id),
    "--description",
    "Revise candidate",
  );
  assert.equal(changes.status, "in_progress");
});

test(
  "the installed CLI, local API and built Kanban share a SQLite workspace",
  { timeout: process.platform === "win32" ? 240_000 : 120_000 },
  async (t) => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "sdd-smoke-"));
    const workspace = join(temporaryRoot, "smoke-project");
    await mkdir(workspace);
    const env = {
      ...process.env,
      SDD_WORKSPACE: workspace,
      SDD_DB: join(workspace, "workspace.sqlite"),
      SDD_MASTER_KEY_FILE: join(workspace, "master.key"),
    };

    const server = localServer(t, workspace, env);
    t.after(async () => {
      try {
        await server.stop();
      } finally {
        await rm(temporaryRoot, { recursive: true, force: true });
      }
    });

    const url = await server.ready;

    const run = (...args) =>
      execFileSync(process.execPath, [cli, ...args], {
        cwd: workspace,
        env,
        encoding: "utf8",
      });

    const health = await request(new URL("/api/health", url), {
      signal: t.signal,
    });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ready" });

    for (const path of ["/v1/models", "/api/gateway/registry", "/api/assist", "/agent", "/operations"]) {
      assert.equal((await request(new URL(path, url), { signal: t.signal })).status, 404, path);
    }

    const title = "Local SDD baseline smoke ticket";
    const ticket = JSON.parse(run("ticket", "create", "--title", title, "--type", "group", "--json"));
    const query = `sdd-${ticket.id}`;
    const cliSearch = JSON.parse(run("ticket", "smart-search", query, "--json"));
    assert.equal(cliSearch.results[0].ticket.id, ticket.id);
    const previousLabel = `vk-${ticket.id}`;
    assert.equal(JSON.parse(run("ticket", "smart-search", previousLabel, "--json")).results[0].ticket.id, ticket.id);
    const searchUrl = new URL("/api/search", url);
    searchUrl.searchParams.set("q", query);
    const search = await request(searchUrl, { signal: t.signal });
    assert.equal(search.status, 200);
    assert.deepEqual(await search.json(), cliSearch);
    assert.equal(JSON.parse(run("ticket", "review", String(ticket.id), "--json")).status, "in_review");
    const tickets = await request(new URL("/api/tickets", url), {
      signal: t.signal,
    });
    assert.equal(tickets.status, 200);
    const ticketsBody = await tickets.json();
    assert.ok(ticketsBody.tickets.some((item) => item.title === title));

    // PV-5/PV-7: HTTP /plan-changes works and GET /api/tickets exposes version summary fields.
    const apiTask = JSON.parse(
      run(
        "ticket",
        "create",
        "--title",
        "Versioned API task",
        "--type",
        "task",
        "--execution-plan",
        "- [ ] First step",
        "--json",
      ),
    );
    run("ticket", "approve", String(apiTask.id), "--json");
    const planChangesRes = await request(new URL(`/api/tickets/${apiTask.id}/plan-changes`, url), {
      method: "POST",
      headers: { Origin: url, "Content-Type": "application/json" },
      body: JSON.stringify({ comment: "Break step one into API and UI" }),
      signal: t.signal,
    });
    assert.equal(planChangesRes.status, 200);
    const changedTask = await planChangesRes.json();
    assert.equal(changedTask.user_reviewed, false);
    assert.equal(changedTask.pending_feedback_count, 1);
    const refreshedList = await (await request(new URL("/api/tickets", url), { signal: t.signal })).json();
    const listItem = refreshedList.tickets.find((item) => item.id === apiTask.id);
    assert.equal(listItem.plan_version, 1);
    assert.equal(listItem.pending_feedback_count, 1);
    assert.match(listItem.latest_pending_feedback, /Break step one/);
    assert.equal(listItem.latest_revision_reason, null);

    // Branch history endpoint returns chronological events + plan_history scoped to requested IDs.
    const historyRes = await request(new URL(`/api/tickets/history?ids=${ticket.id},${apiTask.id}`, url), {
      signal: t.signal,
    });
    assert.equal(historyRes.status, 200);
    const historyBody = await historyRes.json();
    assert.deepEqual(
      historyBody.tickets.map((item) => item.id).sort((a, b) => a - b),
      [ticket.id, apiTask.id].sort((a, b) => a - b),
    );
    assert.ok(historyBody.events.length >= 3);
    assert.ok(
      historyBody.events.some(
        (event) => event.ticket_id === apiTask.id && event.type === "ticket.plan_changes_requested",
      ),
    );
    const apiHistoryTicket = historyBody.tickets.find((item) => item.id === apiTask.id);
    assert.equal(apiHistoryTicket.pending_feedback.length, 1);
    assert.equal(apiHistoryTicket.plan_history.length, 1);
    const badHistoryRes = await request(new URL("/api/tickets/history?ids=abc", url), { signal: t.signal });
    assert.equal(badHistoryRes.status, 400);

    for (const [action, status] of [
      ["move", "in_review"],
      ["move", "closed"],
      ["move", "open"],
      ["close", "closed"],
    ]) {
      const response = await request(new URL(`/api/tickets/${apiTask.id}/${action}`, url), {
        method: "POST",
        headers: { Origin: url, "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
        signal: t.signal,
      });
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.equal(result.status, status);
      assert.equal(result.user_reviewed, false);
      assert.equal(result.local_review, "pending");
    }
    const socket = io(url, { autoConnect: false, reconnection: false });
    t.after(() => {
      socket.disconnect();
    });
    const ready = once(socket, "connect", { signal: AbortSignal.timeout(5_000) });
    socket.once("connect_error", (error) => socket.emitReserved("error", error));
    socket.connect();
    await ready;
    const changed = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No SQLite ticket update reached the board socket")), 5_000);
      socket.on("tickets:changed", (event) => {
        if (event.ticket_id !== ticket.id || event.type !== "ticket.closed") return;
        clearTimeout(timeout);
        resolve(event);
      });
      t.after(() => clearTimeout(timeout));
    });
    const boardMcp = new Client({ name: "board-smoke", version: "1.0.0" });
    try {
      await boardMcp.connect(
        new StdioClientTransport({ command: process.execPath, args: [mcp, "--workspace"], cwd: workspace, env }),
      );
      const result = await boardMcp.callTool({
        name: "ticket_move",
        arguments: { id: ticket.id, status: "closed", description: "Verify the live board update" },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      const event = await changed;
      assert.equal(event.source, "sqlite");
      assert.equal(event.ticket_status, "closed");
      const response = await request(new URL(`/api/tickets/${ticket.id}`, url), { signal: t.signal });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).status, "closed");
    } finally {
      await boardMcp.close();
      socket.disconnect();
    }

    const kanban = await request(url, { signal: t.signal });
    assert.equal(kanban.status, 200);
    assert.match(await kanban.text(), /<div id="root">/);

    const fixture = fileURLToPath(new URL("../fixtures/.sdd/ticket-to-delivery.json", import.meta.url));
    const definition = await readFile(fixture, "utf8");
    const validator = new URL("/api/sdd/v0/workflows/validate", url);
    const postDefinition = (body) =>
      request(validator, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: t.signal,
      });
    const expected = JSON.parse(run("sdd-validate-workflow", fixture));
    assert.equal(expected.valid, true);
    assert.match(expected.reference.contentHash, /^[a-f0-9]{64}$/);
    const accepted = await postDefinition(definition);
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), expected);

    const invalid = JSON.parse(definition);
    invalid.steps[0].transitions[0].to = "missing-step";
    const rejected = await postDefinition(JSON.stringify(invalid));
    assert.equal(rejected.status, 400);
    const result = await rejected.json();
    assert.equal(result.valid, false);
    assert.equal(result.error.code, "invalid_input");
    assert.match(result.error.correlationId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(result.error.details[0].path, ["steps", 0, "transitions", 0, "to"]);

    const malformed = await postDefinition("{");
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, "invalid_input");

    const feature = JSON.parse(
      run(
        "ticket",
        "create",
        "--type",
        "feature",
        "--parent-id",
        String(ticket.id),
        "--title",
        "Invoice exports",
        "--json",
      ),
    );
    const graph = await request(new URL(`/api/tickets/${feature.id}/graph`, url), { signal: t.signal });
    assert.equal(graph.status, 200);
    assert.deepEqual(await graph.json(), JSON.parse(run("ticket", "graph", String(feature.id))));
    assert.equal((await request(new URL("/sdd/knowledge", url), { signal: t.signal })).status, 200);
    for (const path of ["/sdd/runs", "/sdd/reviews", "/api/sdd/v0/projects/smoke-project/runs"]) {
      assert.equal((await request(new URL(path, url), { signal: t.signal })).status, 404);
    }
    const database = new DatabaseSync(env.SDD_DB, { readOnly: true });
    try {
      assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE name LIKE 'sdd_workflow_%'").get().count,
        0,
      );
      assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
      database.close();
    }
  },
);

test(
  "simulated agent queries linked decisions and live implementation or review context",
  { timeout: 90_000 },
  async (t) => {
    const workspace = await mkdtemp(join(tmpdir(), "sdd-agent-context-"));
    const env = { ...process.env, SDD_WORKSPACE: workspace, SDD_DB: join(workspace, "workspace.sqlite") };
    const client = new Client({ name: "simulated-implementation-agent", version: "1.0.0" });
    const reviewer = new Client({ name: "simulated-review-agent", version: "1.0.0" });
    const nativeClient = new Client({ name: "simulated-native-agent", version: "1.0.0" });
    t.after(async () => {
      try {
        await Promise.all([client.close(), reviewer.close(), nativeClient.close()]);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    });

    const git = (...args) => execFileSync("git", args, { cwd: workspace, encoding: "utf8" }).trim();
    git("init", "-q");
    await writeFile(join(workspace, "inventory.js"), "export const inventoryLimit = 3;\n");
    await writeFile(join(workspace, ".gitignore"), "workspace.sqlite*\n.codex/\n");
    await writeFile(
      join(workspace, "PROJECTS.md"),
      "```yaml\ncapability-bindings:\n  native-verification: ticket-check\n```\n",
    );
    await writeFile(
      join(workspace, "inventory.test.mjs"),
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { inventoryLimit } from "./inventory.js";\ntest("inventory limit is seven", () => assert.equal(inventoryLimit, 7));\n',
    );
    git("add", "inventory.js", "inventory.test.mjs", ".gitignore", "PROJECTS.md");
    git("-c", "user.name=SDD", "-c", "user.email=sdd@example.test", "commit", "-qm", "Inventory baseline");
    const head = git("rev-parse", "HEAD");
    await writeFile(join(workspace, "inventory.js"), "export const inventoryLimit = 7;\n");
    await writeFile(join(workspace, "private.js"), "untracked");

    const run = (...args) =>
      JSON.parse(execFileSync(process.execPath, [cli, "ticket", ...args, "--json"], { cwd: workspace, env }));
    const group = run("create", "--type", "group", "--title", "Warehouse");
    const feature = run("create", "--type", "feature", "--parent-id", group.id, "--title", "Stock controls");
    const task = run("create", "--type", "task", "--parent-id", feature.id, "--title", "Update stock controls");
    const decision = run(
      "create",
      "--type",
      "decision",
      "--parent-id",
      feature.id,
      "--title",
      "Inventory limit",
      "--specification",
      "Inventory limit must be seven.",
    );
    const taskRevision = run("get", task.id).knowledge_revisions[0].revision_id;
    const decisionRevision = run("get", decision.id).knowledge_revisions[0].revision_id;
    run(
      "link-revision",
      task.id,
      "--from-revision-id",
      taskRevision,
      "--to-revision-id",
      decisionRevision,
      "--link-type",
      "implements",
    );

    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [mcp, "--workspace"],
        cwd: workspace,
        env,
      }),
    );
    const contextRequest = { id: task.id, query: "inventory limit", path: "inventory.js" };
    const call = (args) => client.callTool({ name: "ticket_agent_context", arguments: { ...contextRequest, ...args } });
    const response = await call({ role: "implementation" });
    assert.notEqual(response.isError, true, "AW-01: the agent context tool returns combined evidence");
    const implementation = JSON.parse(response.content[0].text);
    assert.equal(implementation.ticket.revision_id, taskRevision);
    assert.equal(implementation.knowledge.results[0].revision_id, decisionRevision);
    assert.equal(implementation.knowledge.results[0].snapshot.specification, "Inventory limit must be seven.");
    assert.equal(implementation.code.head, head);
    assert.equal(implementation.code.content, "export const inventoryLimit = 7;\n");
    assert.equal(implementation.code.diff, undefined);

    const review = await call({ role: "review" });
    assert.notEqual(review.isError, true);
    const reviewContext = JSON.parse(review.content[0].text);
    assert.equal(reviewContext.knowledge.results[0].revision_id, decisionRevision);
    assert.match(reviewContext.code.diff, /\+export const inventoryLimit = 7;/);
    assert.deepEqual(
      run("agent-context", task.id, "--query", contextRequest.query, "--path", contextRequest.path, "--role", "review"),
      reviewContext,
    );

    for (const path of ["../inventory.js", "private.js"]) {
      assert.equal(
        (await call({ role: "implementation", path })).isError,
        true,
        "AW-02: out-of-scope source is rejected",
      );
    }
    await writeFile(join(workspace, "inventory.js"), "export const inventoryLimit = 8;\n");
    const resumed = await call({ role: "implementation" });
    assert.notEqual(resumed.isError, true);
    const resumedContext = JSON.parse(resumed.content[0].text);
    assert.equal(resumedContext.knowledge.results[0].revision_id, decisionRevision);
    assert.equal(resumedContext.code.content, "export const inventoryLimit = 8;\n");

    const prematureReview = await client.callTool({
      name: "ticket_request_review",
      arguments: { id: task.id, description: "Review inventory.js" },
    });
    assert.equal(prematureReview.isError, true, "AW-02: context cannot substitute for verification");
    assert.match(prematureReview.content[0].text, /requires passing verification/);
    run(
      "update",
      task.id,
      "--specification",
      "Update stock controls.",
      "--execution-plan",
      "- [ ] Update inventory.js",
    );
    run("approve", task.id);
    const implementationAssignment = run(
      "agent-assign",
      task.id,
      "--query",
      contextRequest.query,
      "--path",
      contextRequest.path,
      "--role",
      "implementation",
    );
    const command = JSON.stringify([process.execPath, "--test", "inventory.test.mjs"]);
    const reviewAssignment = run(
      "agent-assign",
      task.id,
      "--query",
      contextRequest.query,
      "--path",
      contextRequest.path,
      "--role",
      "review",
      "--scope",
      JSON.stringify(["inventory.test.mjs"]),
      "--command",
      command,
    );
    await reviewer.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [mcp, "--workspace"],
        cwd: workspace,
        env,
      }),
    );
    const reviewServerCall = (name, args) => reviewer.callTool({ name, arguments: { id: task.id, ...args } });
    const serverCall = (name, args) => client.callTool({ name, arguments: { id: task.id, ...args } });
    const move = (assignment_token) =>
      serverCall("ticket_move", {
        status: "in_progress",
        description: "Start implementation",
        ...(assignment_token ? { assignment_token } : {}),
      });
    assert.match((await move()).content[0].text, /assignment/i);
    const hook = (assignment_token, event) => serverCall("ticket_agent_hook", { assignment_token, event });
    const beforeAction = (assignment_token, action) =>
      serverCall("ticket_agent_hook", {
        assignment_token,
        event: "before-action",
        action,
      });
    assert.match(
      (await beforeAction(implementationAssignment.assignment_token, "start-implementation")).content[0].text,
      /missing or stale/i,
    );
    assert.equal((await beforeAction("x".repeat(43), "start-implementation")).isError, true);
    const deniedPreflight = run("agent-evidence", task.id);
    assert.equal(deniedPreflight.total_checkpoints, 0);
    assert.equal(deniedPreflight.execution.stage, "ready");
    assert.equal(deniedPreflight.policy_violations_truncated, false);
    const [{ created_at: denialTime, ...denial }] = deniedPreflight.policy_violations;
    assert.ok(Number.isFinite(Date.parse(denialTime)));
    assert.deepEqual(denial, {
      assignment_id: implementationAssignment.assignment_id,
      action: "start-implementation",
      stage: "ready",
      reason: "stale-context",
    });
    assert.equal(deniedPreflight.policy_violations.length, 1);
    const started = await hook(implementationAssignment.assignment_token, "step-start");
    assert.notEqual(started.isError, true, "AW-03: the start hook returns assigned context");
    const assignedContext = JSON.parse(started.content[0].text);
    assert.equal(assignedContext.context.code.content, "export const inventoryLimit = 8;\n");
    assert.equal(assignedContext.context.knowledge.results[0].revision_id, decisionRevision);
    assert.equal(assignedContext.assignment.role, "implementation");
    assert.equal(assignedContext.policy.version, 1, "RT-05: execution pins a policy snapshot");
    assert.equal(assignedContext.policy.require_clean_start, false);
    await writeFile(
      join(workspace, ".sdd-agent-policy.json"),
      JSON.stringify({ version: 1, require_clean_start: true }),
    );
    const pinnedPolicy = JSON.parse(
      (await hook(implementationAssignment.assignment_token, "step-resume")).content[0].text,
    );
    assert.equal(
      pinnedPolicy.policy.require_clean_start,
      false,
      "RT-05: policy edits do not affect an active execution",
    );
    await rm(join(workspace, ".sdd-agent-policy.json"));
    assert.notEqual((await hook(implementationAssignment.assignment_token, "step-resume")).isError, true);
    assert.equal(assignedContext.execution.stage, "ready", "RT-01: assignment opens a durable execution");
    assert.ok(assignedContext.execution.id > 0);
    await rm(join(workspace, "private.js"));
    assert.notEqual((await hook(reviewAssignment.assignment_token, "step-start")).isError, true);
    assert.match((await beforeAction(reviewAssignment.assignment_token, "verify")).content[0].text, /does not permit/);
    await writeFile(join(workspace, "private.js"), "untracked");
    const deniedTransitions = run("agent-evidence", task.id);
    assert.deepEqual(
      deniedTransitions.policy_violations.map(({ assignment_id, action, stage, reason }) => [
        assignment_id,
        action,
        stage,
        reason,
      ]),
      [
        [implementationAssignment.assignment_id, "start-implementation", "ready", "stale-context"],
        [reviewAssignment.assignment_id, "verify", "ready", "stage-not-permitted"],
      ],
    );
    assert.deepEqual(deniedTransitions.transitions, deniedPreflight.transitions);
    assert.equal((await move(reviewAssignment.assignment_token)).isError, true);
    const beforeStart = run("get", task.id);
    const rollbackFixture = new DatabaseSync(env.SDD_DB);
    try {
      rollbackFixture.exec(`
        CREATE TRIGGER reject_execution_start BEFORE INSERT ON ticket_execution_transitions
        WHEN NEW.action = 'start' BEGIN SELECT RAISE(ABORT, 'fixture: transition storage unavailable'); END;
      `);
      assert.equal((await move(implementationAssignment.assignment_token)).isError, true);
      const afterStart = run("get", task.id);
      assert.equal(afterStart.status, beforeStart.status, "RT-15: a failed transition rolls back the ticket status");
      assert.deepEqual(afterStart.events, beforeStart.events);
      const rollbackEvidence = run("agent-evidence", task.id);
      assert.equal(rollbackEvidence.execution.stage, "ready");
      assert.deepEqual(
        rollbackEvidence.transitions.map(({ action }) => action),
        ["opened"],
      );
    } finally {
      rollbackFixture.exec("DROP TRIGGER IF EXISTS reject_execution_start");
      rollbackFixture.close();
    }
    const movedToImplementation = run(
      "move",
      task.id,
      "--status",
      "in_progress",
      "--assignment-token",
      implementationAssignment.assignment_token,
    );
    assert.equal(movedToImplementation.status, "in_progress");
    const startEvent = movedToImplementation.events.at(-1);
    assert.equal(startEvent.type, "ticket.implementation_started");
    assert.ok(movedToImplementation.workflow_version);
    assert.equal(startEvent.payload.workflow_version, movedToImplementation.workflow_version);
    await writeFile(join(workspace, "inventory.js"), "export const inventoryLimit = 7;\n");
    assert.match((await move(implementationAssignment.assignment_token)).content[0].text, /stale/i);
    await client.close();
    const preVersionDb = new DatabaseSync(env.SDD_DB);
    try {
      if (
        preVersionDb
          .prepare("SELECT 1 FROM pragma_table_info('ticket_executions') WHERE name = ?")
          .get("workflow_version")
      ) {
        preVersionDb.exec("ALTER TABLE ticket_executions DROP COLUMN workflow_version");
      }
    } finally {
      preVersionDb.close();
    }
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [mcp, "--workspace"],
        cwd: workspace,
        env,
      }),
    );
    const resumedAssignment = await hook(implementationAssignment.assignment_token, "step-resume");
    assert.notEqual(resumedAssignment.isError, true);
    const recovered = JSON.parse(resumedAssignment.content[0].text);
    assert.equal(recovered.execution.id, assignedContext.execution.id, "RT-02: reconnect resumes the same execution");
    assert.equal(recovered.execution.stage, "implementing");
    assert.equal(recovered.execution.workflow_version, 1, "RT-13: existing executions retain the managed workflow");
    assert.equal(recovered.next_action, "implement");
    assert.notEqual(recovered.checkpoint.id, assignedContext.checkpoint.id);
    const versionFixture = new DatabaseSync(env.SDD_DB);
    try {
      const setVersion = versionFixture.prepare("UPDATE ticket_executions SET workflow_version = ? WHERE id = ?");
      setVersion.run(999, recovered.execution.id);
      const unsupported = await hook(implementationAssignment.assignment_token, "step-resume");
      assert.equal(unsupported.isError, true);
      assert.match(unsupported.content[0].text, /Unsupported managed workflow version: 999/);
      setVersion.run(1, recovered.execution.id);
    } finally {
      versionFixture.close();
    }
    const evidenceBeforeSource = run("agent-evidence", task.id);
    const supplement = await serverCall("ticket_assignment_source", {
      assignment_token: implementationAssignment.assignment_token,
      path: "inventory.js",
      max_bytes: 512,
    });
    assert.notEqual(supplement.isError, true, "RT-04: the assigned source tool returns scoped evidence");
    const sourceEvidence = JSON.parse(supplement.content[0].text);
    assert.equal(sourceEvidence.code.head, recovered.context.code.head);
    assert.equal(sourceEvidence.code.content, "export const inventoryLimit = 7;\n");
    assert.ok(Buffer.byteLength(supplement.content[0].text) <= 512);
    const unrelated = await serverCall("ticket_assignment_source", {
      assignment_token: implementationAssignment.assignment_token,
      path: "PROJECTS.md",
      max_bytes: 512,
    });
    assert.equal(unrelated.isError, true, "RT-04: an assignment cannot read unrelated source through this tool");
    await writeFile(join(workspace, "inventory.js"), `// ${"x".repeat(768)}\n${sourceEvidence.code.content}`);
    const trimmedSource = await serverCall("ticket_assignment_source", {
      assignment_token: implementationAssignment.assignment_token,
      path: "inventory.js",
      max_bytes: 512,
    });
    await writeFile(join(workspace, "inventory.js"), sourceEvidence.code.content);
    assert.notEqual(trimmedSource.isError, true, trimmedSource.content[0].text);
    assert.deepEqual(JSON.parse(trimmedSource.content[0].text).omissions, ["code.content"]);
    const { source_deliveries, source_deliveries_truncated, ...sourceState } = run("agent-evidence", task.id);
    const {
      source_deliveries: initialSources,
      source_deliveries_truncated: initialSourceTruncated,
      ...beforeSource
    } = evidenceBeforeSource;
    assert.deepEqual(initialSources, []);
    assert.equal(initialSourceTruncated, false);
    assert.equal(source_deliveries_truncated, false);
    assert.deepEqual(sourceState, beforeSource);
    assert.deepEqual(
      source_deliveries.map(({ id, created_at, ...delivery }) => delivery),
      [supplement, trimmedSource].map(({ content: [{ text }] }) => {
        const { assignment_id, code, omissions = [] } = JSON.parse(text);
        return {
          assignment_id,
          path: "inventory.js",
          head,
          revision: createHash("sha256").update(JSON.stringify(code)).digest("hex"),
          max_bytes: 512,
          response_bytes: Buffer.byteLength(text),
          omissions,
        };
      }),
    );
    const noSkillGrant = await serverCall("ticket_assignment_skill", {
      assignment_token: implementationAssignment.assignment_token,
      name: "stock-check",
    });
    assert.equal(noSkillGrant.isError, true);
    assert.match(noSkillGrant.content[0].text, /not allowed/);
    const knowledgeBefore = run("agent-evidence", task.id);
    const knowledgeRequest = {
      assignment_token: implementationAssignment.assignment_token,
      query: contextRequest.query,
    };
    const extraKnowledge = await serverCall("ticket_assignment_knowledge", knowledgeRequest);
    assert.notEqual(extraKnowledge.isError, true, extraKnowledge.content[0].text);
    const extraKnowledgeResult = JSON.parse(extraKnowledge.content[0].text);
    assert.equal(extraKnowledgeResult.results[0].revision_id, decisionRevision);
    assert.equal(extraKnowledgeResult.results[0].snapshot.specification, "Inventory limit must be seven.");
    assert.ok(!Object.hasOwn(extraKnowledgeResult, "code"));
    const smallKnowledge = await serverCall("ticket_assignment_knowledge", { ...knowledgeRequest, max_bytes: 1024 });
    assert.notEqual(smallKnowledge.isError, true, smallKnowledge.content[0].text);
    assert.ok(Buffer.byteLength(smallKnowledge.content[0].text) <= 1024);
    assert.equal(JSON.parse(smallKnowledge.content[0].text).truncated, true);
    const unassignedKnowledge = await serverCall("ticket_assignment_knowledge", {
      ...knowledgeRequest,
      assignment_token: "A".repeat(43),
    });
    assert.equal(unassignedKnowledge.isError, true);
    const { knowledge_deliveries, knowledge_deliveries_truncated, ...knowledgeAfter } = run("agent-evidence", task.id);
    const {
      knowledge_deliveries: previousKnowledge,
      knowledge_deliveries_truncated: previousTruncated,
      ...priorState
    } = knowledgeBefore;
    assert.deepEqual(knowledgeAfter, priorState);
    assert.deepEqual(previousKnowledge, []);
    assert.equal(previousTruncated, false);
    assert.equal(knowledge_deliveries_truncated, false);
    assert.deepEqual(
      knowledge_deliveries.map(({ id, created_at, ...delivery }) => delivery),
      [extraKnowledge, smallKnowledge].map(({ content: [{ text }] }, index) => {
        const { assignment_id, results, truncated } = JSON.parse(text);
        return {
          assignment_id,
          revision_ids: results.map(({ revision_id }) => revision_id),
          max_bytes: index === 0 ? 8192 : 1024,
          response_bytes: Buffer.byteLength(text),
          truncated,
        };
      }),
    );
    const limited = await serverCall("ticket_assignment_context", {
      assignment_token: implementationAssignment.assignment_token,
      max_bytes: 1024,
    });
    assert.notEqual(limited.isError, true);
    assert.ok(Buffer.byteLength(limited.content[0].text) <= 1024);
    const limitedContext = JSON.parse(limited.content[0].text);
    assert.equal(limitedContext.checkpoint.id, recovered.checkpoint.id);
    assert.ok(limitedContext.omissions.length > 0);

    const sourceOnly = await serverCall("ticket_assignment_context", {
      assignment_token: implementationAssignment.assignment_token,
      categories: ["source"],
    });
    assert.notEqual(sourceOnly.isError, true, sourceOnly.content[0].text);
    const selected = JSON.parse(sourceOnly.content[0].text);
    assert.equal(selected.context.knowledge.results, undefined, "RT-16: omit unselected knowledge text");
    assert.equal(selected.context.knowledge.query, undefined);
    assert.equal(selected.context.ticket.specification_excerpt, undefined);
    assert.equal(selected.context.ticket.execution_plan_excerpt, undefined);
    assert.equal(selected.plugins, undefined);
    assert.equal(selected.context.code.content, recovered.context.code.content);
    assert.deepEqual(selected.checkpoint, recovered.checkpoint);
    assert.equal(selected.next_action, recovered.next_action);
    assert.deepEqual(selected.omissions, [
      "ticket.execution_plan_excerpt",
      "ticket.specification_excerpt",
      "knowledge.results",
      "plugins",
      "knowledge.query",
    ]);
    assert.deepEqual(
      run(
        "agent-context",
        task.id,
        "--assignment-token",
        implementationAssignment.assignment_token,
        "--categories",
        "source",
      ),
      selected,
    );
    const narrowed = await serverCall("ticket_agent_hook", {
      assignment_token: implementationAssignment.assignment_token,
      event: "step-resume",
      categories: ["task", "knowledge", "source"],
      max_bytes: 1024,
    });
    assert.notEqual(narrowed.isError, true, narrowed.content[0].text);
    assert.ok(Buffer.byteLength(narrowed.content[0].text) <= 1024);
    const narrowedContext = JSON.parse(narrowed.content[0].text);
    assert.equal(narrowedContext.checkpoint.id, recovered.checkpoint.id);
    assert.ok(narrowedContext.omissions.includes("plugins"), "RT-16: retain selection omissions when trimming");
    assert.ok(narrowedContext.omissions.includes("knowledge.results"), "RT-16: record subsequent budget omissions");
    const invalidCategory = await serverCall("ticket_agent_hook", {
      assignment_token: implementationAssignment.assignment_token,
      event: "step-resume",
      categories: ["unknown"],
    });
    assert.equal(invalidCategory.isError, true);

    execFileSync(process.execPath, [cli, "agent-hooks", "install", "--harness", "codex"], { cwd: workspace, env });
    const codexHooks = JSON.parse(
      await readFile(new URL("../../integrations/codex/runtime/hooks/hooks.json", import.meta.url), "utf8"),
    );
    assert.deepEqual(codexHooks, JSON.parse(await readFile(join(workspace, ".codex", "hooks.json"), "utf8")));
    const claudeHooks = JSON.parse(
      await readFile(new URL("../../integrations/claude-code/runtime/hooks/hooks.json", import.meta.url), "utf8"),
    );
    const registrations = { codex: codexHooks, "claude-code": claudeHooks };
    const nativeSessionId = "native-session-fixture";
    const nativeEvent = (harness, hook_event_name, payload) => {
      const command = registrations[harness].hooks[hook_event_name]?.[0].hooks[0].command;
      assert.ok(command, `${harness} must register ${hook_event_name}`);
      return JSON.parse(
        execFileSync(process.execPath, [cli, ...command.split(" ").slice(1)], {
          cwd: workspace,
          env: {
            ...env,
            SDD_AGENT_TICKET_ID: String(task.id),
            SDD_ASSIGNMENT_TOKEN: implementationAssignment.assignment_token,
          },
          input: JSON.stringify({ hook_event_name, ...payload }),
        }),
      );
    };
    const nativeHook = (harness, source, session_id) => nativeEvent(harness, "SessionStart", { source, session_id });
    for (const harness of ["claude-code", "codex"]) {
      nativeHook(harness, "startup", nativeSessionId);
      const native = nativeHook(harness, "resume", nativeSessionId);
      const payload = JSON.parse(native.hookSpecificOutput.additionalContext);
      assert.equal(
        payload.execution.id,
        recovered.execution.id,
        "RT-06: the native session bridge resumes the execution",
      );
      assert.equal(payload.checkpoint.id, recovered.checkpoint.id);
    }
    nativeHook("codex", "resume");
    const nativeEvidence = run("agent-evidence", task.id);
    assert.equal(
      nativeEvidence.context_deliveries.at(-1).requested_max_bytes,
      null,
      "Native context delivery should use the pinned assignment budget by default",
    );
    assert.equal(nativeEvidence.sessions_truncated, false);
    assert.deepEqual(
      nativeEvidence.sessions.map(({ harness, assignment_id, checkpoint_id, first_event, last_event }) => ({
        harness,
        assignment_id,
        checkpoint_id,
        first_event,
        last_event,
      })),
      ["claude-code", "codex"].map((harness) => ({
        harness,
        assignment_id: implementationAssignment.assignment_id,
        checkpoint_id: recovered.checkpoint.id,
        first_event: "step-start",
        last_event: "step-resume",
      })),
    );
    assert.ok(!JSON.stringify(nativeEvidence).includes(nativeSessionId));
    for (const harness of ["claude-code", "codex"]) {
      const session = { session_id: nativeSessionId };
      const tool_name = "mcp__sdd_workspace__ticket_move";
      const tool_input = {
        id: task.id,
        status: "in_progress",
      };
      const wrong = nativeEvent(harness, "PreToolUse", {
        ...session,
        tool_name,
        tool_input: { ...tool_input, id: feature.id },
      });
      assert.equal(wrong.hookSpecificOutput.permissionDecision, "deny");
      const wrongToken = nativeEvent(harness, "PreToolUse", {
        ...session,
        tool_name,
        tool_input: { ...tool_input, assignment_token: reviewAssignment.assignment_token },
      });
      assert.equal(wrongToken.hookSpecificOutput.permissionDecision, "deny");
      assert.deepEqual(nativeEvent(harness, "PreToolUse", { ...session, tool_name, tool_input }), {});
      assert.deepEqual(nativeEvent(harness, "PostToolUse", { ...session, tool_name, tool_input }), {});
      for (const event of ["SubagentStart", "SubagentStop"]) {
        nativeEvent(harness, event, { ...session, agent_id: "native-child-fixture" });
      }
    }
    const lifecycle = run("agent-evidence", task.id);
    assert.equal(lifecycle.execution.stage, nativeEvidence.execution.stage);
    assert.deepEqual(
      lifecycle.native_events.map(({ event, action }) => [event, action]),
      [
        ["after-action", "start-implementation"],
        ["subagent-start", null],
        ["subagent-stop", null],
        ["after-action", "start-implementation"],
        ["subagent-start", null],
        ["subagent-stop", null],
      ],
    );
    assert.equal(lifecycle.native_events[1].subject, lifecycle.native_events[2].subject);
    assert.ok(!JSON.stringify(lifecycle.native_events).includes("native-child-fixture"));

    const endingSession = { session_id: nativeSessionId };
    assert.deepEqual(nativeEvent("codex", "SessionEnd", endingSession), {});
    const ended = run("agent-evidence", task.id);
    assert.equal(ended.native_events.at(-1).event, "session-end");
    const restart = nativeHook("codex", "resume", nativeSessionId);
    assert.equal(JSON.parse(restart.hookSpecificOutput.additionalContext).execution.id, ended.execution.id);

    const copilotHooks = JSON.parse(
      await readFile(new URL("../../integrations/copilot/runtime/hooks.json", import.meta.url), "utf8"),
    ).hooks;
    const copilotSession = { sessionId: "copilot-session-fixture" };
    const copilotBinding = {
      SDD_AGENT_TICKET_ID: String(task.id),
      SDD_ASSIGNMENT_TOKEN: implementationAssignment.assignment_token,
    };
    const copilotEvent = (event, payload, overrides = copilotBinding) => {
      const { command } = copilotHooks[event][0];
      const output = execFileSync(process.execPath, [cli, ...command.split(" ").slice(1)], {
        cwd: workspace,
        env: { ...env, ...overrides },
        input: JSON.stringify({ ...copilotSession, ...payload }),
        encoding: "utf8",
      });
      return output ? JSON.parse(output) : undefined;
    };
    const prompt = `Plan SDD-${task.id}`;
    const transformedPrompt = `Editor selection attached\n\n${prompt}`;
    const intake = copilotEvent("userPromptTransformed", { prompt, transformedPrompt }, { SDD_AGENT_WORKFLOW: "work" });
    assert.ok(intake.modifiedTransformedPrompt.startsWith(`${transformedPrompt}\n\n`));
    assert.match(intake.modifiedTransformedPrompt, /Update stock controls/);
    assert.equal(
      copilotEvent("userPromptTransformed", { prompt, transformedPrompt }, { SDD_AGENT_WORKFLOW: "read-only" }),
      undefined,
    );

    const copilotStarted = copilotEvent("sessionStart", { source: "startup" });
    assert.equal(JSON.parse(copilotStarted.additionalContext).execution.id, ended.execution.id);
    const managedName = "sdd_workspace-ticket_move";
    for (const event of ["preToolUse", "postToolUse"]) {
      const matcher = new RegExp(`^(?:${copilotHooks[event][0].matcher})$`);
      assert.ok(matcher.test(managedName));
      assert.ok(matcher.test("bash"));
      assert.ok(!matcher.test(`unrelated-${managedName}`));
    }
    const managed = { toolName: managedName, toolArgs: { id: task.id, status: "in_progress" } };
    const wrongCopilotTool = copilotEvent("preToolUse", {
      ...managed,
      toolArgs: { ...managed.toolArgs, id: feature.id },
    });
    assert.equal(wrongCopilotTool.permissionDecision, "deny");
    assert.match(wrongCopilotTool.permissionDecisionReason, /must match/);
    assert.deepEqual(copilotEvent("preToolUse", managed), {});
    assert.deepEqual(copilotEvent("postToolUse", managed), {});
    assert.deepEqual(copilotEvent("sessionEnd", {}), {});
    const copilotResumed = copilotEvent("userPromptTransformed", {
      sessionId: "copilot-restarted-fixture",
      prompt,
      transformedPrompt,
    });
    const copilotCheckpoint = JSON.parse(
      copilotResumed.modifiedTransformedPrompt.slice(transformedPrompt.length).trim(),
    );
    assert.equal(copilotCheckpoint.execution.id, ended.execution.id);
    assert.equal(copilotCheckpoint.checkpoint.id, recovered.checkpoint.id);
    const copilotEvidence = run("agent-evidence", task.id);
    assert.equal(copilotEvidence.execution.stage, ended.execution.stage);
    assert.deepEqual(
      copilotEvidence.native_events.slice(-2).map(({ event }) => event),
      ["after-action", "session-end"],
    );

    const antigravity = (hookEventName, fields = {}) => {
      const output = execFileSync(process.execPath, [cli, "agent-hooks", "dispatch", "--harness", "antigravity"], {
        cwd: workspace,
        env: { ...env, ...copilotBinding },
        input: JSON.stringify({ hookEventName, conversationId: "agy-fixture", ...fields }),
        encoding: "utf8",
      });
      assert.ok(!output.includes(implementationAssignment.assignment_token));
      return JSON.parse(output);
    };
    const start = antigravity("SessionStart");
    const session = JSON.parse(start.injectSteps[0].systemMessage.systemMessage);
    assert.equal(session.execution.id, ended.execution.id);
    const eager = { name: "mcp_sdd_workspace_ticket_move", args: managed.toolArgs };
    const lazy = {
      name: "call_mcp_tool",
      args: {
        ServerName: "sdd_workspace",
        ToolName: "ticket_move",
        Arguments: { ...managed.toolArgs, id: feature.id },
      },
    };
    assert.equal(antigravity("PreToolUse", { toolCall: lazy }).decision, "deny");
    assert.equal(antigravity("PreToolUse", { toolCall: { ...eager, args: lazy.args.Arguments } }).decision, "deny");
    assert.deepEqual(antigravity("PreToolUse", { toolCall: eager }), {});
    assert.deepEqual(antigravity("PostToolUse", { toolCall: eager, error: "failed" }), {});
    assert.deepEqual(antigravity("PostToolUse", { toolCall: eager }), {});
    const observed = run("agent-evidence", task.id);
    assert.equal(observed.execution.stage, ended.execution.stage);
    assert.equal(
      observed.native_events.filter((row) => row.event === "after-action").length,
      copilotEvidence.native_events.filter((row) => row.event === "after-action").length + 1,
    );
    const agyResumed = antigravity("SessionStart", { conversationId: "agy-restarted" });
    assert.equal(
      JSON.parse(agyResumed.injectSteps[0].systemMessage.systemMessage).checkpoint.id,
      recovered.checkpoint.id,
    );

    await nativeClient.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [mcp, "--workspace"],
        cwd: workspace,
        env: {
          ...env,
          SDD_AGENT_TICKET_ID: String(task.id),
          SDD_ASSIGNMENT_TOKEN: implementationAssignment.assignment_token,
        },
      }),
    );
    const nativeCall = (name, args) => nativeClient.callTool({ name, arguments: { id: task.id, ...args } });
    const nativeContext = await nativeCall("ticket_assignment_context", {});
    assert.equal(nativeContext.isError, undefined, nativeContext.content[0].text);
    assert.equal(JSON.parse(nativeContext.content[0].text).execution.id, ended.execution.id);
    assert.ok(!nativeContext.content[0].text.includes(implementationAssignment.assignment_token));
    assert.equal((await nativeCall("ticket_assignment_context", { id: feature.id })).isError, true);
    assert.equal(
      (await nativeCall("ticket_assignment_context", { assignment_token: reviewAssignment.assignment_token })).isError,
      true,
    );

    assert.equal(
      JSON.parse(resumedAssignment.content[0].text).context.code.content,
      "export const inventoryLimit = 7;\n",
    );
    assert.notEqual(
      (await nativeCall("ticket_move", { status: "in_progress", description: "Native managed start" })).isError,
      true,
    );
    const server = localServer(t, workspace, env);
    try {
      const url = await server.ready;
      const manualResponse = await request(new URL(`/api/tickets/${task.id}/move`, url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "in_progress" }),
        signal: t.signal,
      });
      assert.equal(manualResponse.status, 200);
      const manuallyMoved = await manualResponse.json();
      assert.equal(manuallyMoved.status, "in_progress");
      assert.equal(manuallyMoved.events.at(-1).type, "ticket.status_changed");
      const response = await request(new URL(`/api/tickets/${task.id}/move`, url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "in_progress", assignment_token: implementationAssignment.assignment_token }),
        signal: t.signal,
      });
      assert.equal(response.status, 200);
      const ticket = await response.json();
      assert.equal(ticket.status, "in_progress");
      assert.equal(ticket.events.at(-1).type, "ticket.implementation_started");
      assert.equal(ticket.events.at(-1).payload.workflow_version, ticket.workflow_version);
    } finally {
      await server.stop();
    }
    const reviewStart = await hook(reviewAssignment.assignment_token, "step-start");
    assert.notEqual(reviewStart.isError, true);
    const reviewCall = (assignment_token) =>
      reviewServerCall("ticket_request_review", { assignment_token, description: "Review inventory.js" });
    assert.equal((await reviewCall(implementationAssignment.assignment_token)).isError, true);
    assert.match(
      (await reviewCall(reviewAssignment.assignment_token)).content[0].text,
      /outside the assignment scope/i,
    );
    await rm(join(workspace, "private.js"));
    const cleanScope = await hook(reviewAssignment.assignment_token, "step-resume");
    assert.notEqual(cleanScope.isError, true);
    assert.match((await reviewCall(reviewAssignment.assignment_token)).content[0].text, /verification/i);

    const nativeTest = join(workspace, "inventory.test.mjs");
    await writeFile(nativeTest, (await readFile(nativeTest, "utf8")) + "// Exercise the approved inventory limit.\n");
    git("add", "inventory.js", "inventory.test.mjs");
    git("-c", "user.name=SDD", "-c", "user.email=sdd@example.test", "commit", "-qm", "Implement inventory limit");
    const candidate = git("rev-parse", "HEAD");
    assert.match((await reviewCall(reviewAssignment.assignment_token)).content[0].text, /stale/i);
    const reviewToken = reviewAssignment.assignment_token;
    const fresh = await hook(reviewToken, "step-resume");
    const freshContext = JSON.parse(fresh.content[0].text);
    assert.equal(freshContext.context.code.head, candidate);
    assert.match(freshContext.context.code.diff, /-export const inventoryLimit = 3;/);
    assert.match(freshContext.context.code.diff, /\+export const inventoryLimit = 7;/);
    assert.equal(freshContext.plugins.capabilities["native-verification"], "ticket-check");
    assert.deepEqual(freshContext.plugins.sources, ["PROJECTS.md"]);
    const direct = await reviewServerCall("ticket_assignment_context", { assignment_token: reviewToken });
    assert.deepEqual(JSON.parse(direct.content[0].text), freshContext);

    assert.deepEqual(freshContext.assignment.scope, ["inventory.js", "inventory.test.mjs"]);
    assert.match(freshContext.context.ticket.execution_plan_excerpt, /Update inventory.js/);
    const manual = await Promise.all([
      serverCall("ticket_brief", {}),
      serverCall("ticket_knowledge_search", { query: contextRequest.query }),
      run("agent-context", task.id, "--query", contextRequest.query, "--path", contextRequest.path, "--role", "review")
        .code,
    ]);
    t.diagnostic(
      JSON.stringify({
        manual: { calls: manual.length, response_bytes: Buffer.byteLength(JSON.stringify(manual)) },
        hook: { calls: 1, response_bytes: Buffer.byteLength(fresh.content[0].text) },
      }),
    );

    const substitute = spawnSync(
      process.execPath,
      [
        cli,
        "ticket",
        "verify",
        String(task.id),
        "--command",
        JSON.stringify([process.execPath, "-e", "process.exit(0)"]),
        "--assignment-token",
        reviewToken,
        "--json",
      ],
      { cwd: workspace, env, encoding: "utf8" },
    );
    assert.notEqual(substitute.status, 0, "AW-04: an assigned reviewer cannot replace the native verifier");
    assert.match(substitute.stderr, /pinned verifier/i);
    const verified = run("verify", task.id, "--command", command, "--assignment-token", reviewToken);
    assert.equal(verified.passed, true);
    assert.equal(verified.commit, candidate);
    const preflight = await beforeAction(reviewToken, "request-review");
    assert.notEqual(preflight.isError, true, "AW-04: before-action uses the managed review policy");
    assert.equal(JSON.parse(preflight.content[0].text).candidate, candidate);
    assert.deepEqual(run("agent-evidence", task.id).policy_violations, deniedTransitions.policy_violations);
    const accepted = await reviewCall(reviewToken);
    assert.notEqual(accepted.isError, true, accepted.content[0].text);
    assert.equal(JSON.parse(accepted.content[0].text).local_review, "requested");
    const retry = await reviewCall(reviewToken);
    assert.notEqual(retry.isError, true);
    assert.equal(JSON.parse(retry.content[0].text).events.length, JSON.parse(accepted.content[0].text).events.length);
    const moved = run("review", task.id);
    assert.equal(moved.status, "in_review");
    assert.equal(moved.local_review, "requested");
    const prematureCommit = await reviewServerCall("ticket_add_commit", { commit_hash: candidate });
    assert.equal(prematureCommit.isError, true);
    assert.match(prematureCommit.content[0].text, /confirmed local review/i);
    run(
      "local-review",
      task.id,
      "--status",
      "confirmed",
      "--actor",
      "user",
      "--verification-event-id",
      verified.event_id,
    );
    assert.equal(run("review", task.id).status, "ready_to_deliver");
    const reviewed = JSON.parse((await hook(reviewToken, "step-resume")).content[0].text);
    assert.equal(reviewed.execution.id, assignedContext.execution.id);
    assert.equal(reviewed.execution.stage, "reviewed");
    assert.equal(reviewed.execution.verification_event_id, verified.event_id);
    assert.equal(reviewed.next_action, "review-confirmed");
    const evidence = run("agent-evidence", task.id);
    const runtimeEvidence = await reviewer.callTool({ name: "ticket_agent_evidence", arguments: { id: task.id } });
    assert.notEqual(runtimeEvidence.isError, true, runtimeEvidence.content[0].text);
    assert.deepEqual(JSON.parse(runtimeEvidence.content[0].text), evidence, "RT-12: shared evidence across adapters");
    const deliveries = evidence.context_deliveries?.filter(
      ({ checkpoint_id }) => checkpoint_id === recovered.checkpoint.id,
    );
    const fullDelivery = deliveries?.find(({ requested_max_bytes }) => requested_max_bytes === null);
    assert.ok(fullDelivery, "RT-14: context evidence records full responses independently of omissions");
    assert.ok(fullDelivery.knowledge_revisions.includes(decisionRevision));
    assert.deepEqual(
      fullDelivery.knowledge_revisions,
      recovered.context.knowledge.results.map(({ revision_id }) => revision_id),
    );
    const limitedDelivery = deliveries.find(({ requested_max_bytes }) => requested_max_bytes === 1024);
    assert.equal(limitedDelivery.effective_max_bytes, 1024);
    assert.equal(limitedDelivery.response_bytes, Buffer.byteLength(limited.content[0].text));
    assert.deepEqual(limitedDelivery.omissions, limitedContext.omissions);
    assert.ok(limitedDelivery.omissions.includes("knowledge.results"));
    assert.deepEqual(limitedDelivery.knowledge_revisions, []);
    const selectedDelivery = deliveries.find(
      ({ response_bytes }) => response_bytes === Buffer.byteLength(sourceOnly.content[0].text),
    );
    assert.deepEqual(selectedDelivery.omissions, selected.omissions);
    assert.deepEqual(selectedDelivery.knowledge_revisions, []);
    assert.equal(evidence.execution.id, reviewed.execution.id, "RT-07: aggregate by execution");
    assert.equal(evidence.verification.id, verified.event_id);
    assert.equal(evidence.verification.commit, candidate);
    assert.deepEqual(
      evidence.transitions?.map(({ action, from_stage, to_stage, verification_event_id }) => [
        action,
        from_stage,
        to_stage,
        verification_event_id,
      ]),
      [
        ["opened", null, "ready", null],
        ["start", "ready", "implementing", null],
        ["verified", "implementing", "verified", verified.event_id],
        ["requested", "verified", "awaiting-review", verified.event_id],
        ["confirmed", "awaiting-review", "reviewed", verified.event_id],
      ],
      "RT-10: evidence records actual transitions, not reconnects, retries or rejected actions",
    );
    assert.deepEqual([...new Set(evidence.checkpoints.map(({ role }) => role))].sort(), ["implementation", "review"]);
    assert.ok(evidence.checkpoints.some(({ id }) => id === recovered.checkpoint.id));
    assert.ok(!JSON.stringify(evidence).includes(reviewToken));

    const foreign = await reviewer.callTool({
      name: "ticket_agent_hook",
      arguments: { id: feature.id, assignment_token: reviewToken, event: "step-resume" },
    });
    assert.match(foreign.content[0].text, /does not authorize this ticket/);
    const projectConfig = join(workspace, "PROJECTS.md");
    const configured = await readFile(projectConfig, "utf8");
    await writeFile(projectConfig, configured.replace("ticket-check", "missing-verifier"));
    assert.match((await hook(reviewToken, "step-resume")).content[0].text, /plugin unavailable/i);
    await writeFile(projectConfig, configured);

    await writeFile(join(workspace, "inventory.js"), "export const inventoryLimit = 9;\n");
    assert.notEqual((await hook(reviewToken, "step-resume")).isError, true);
    assert.match((await reviewCall(reviewToken)).content[0].text, /clean Git candidate/);
    run("update", task.id, "--execution-plan", "- [ ] Recheck inventory", "--revision-reason", "Updated acceptance");
    assert.match((await hook(reviewToken, "step-resume")).content[0].text, /approval/i);
    const policyFile = join(workspace, ".sdd-agent-policy.json");
    await writeFile(
      policyFile,
      JSON.stringify({
        version: 1,
        require_clean_start: true,
        context_by_stage: true,
        context_skills: ["stock-check", "oversized", "linked"],
      }),
    );
    run("approve", task.id);
    const strict = run(
      "agent-assign",
      task.id,
      "--query",
      contextRequest.query,
      "--path",
      contextRequest.path,
      "--role",
      "implementation",
    );
    const strictResponse = await hook(strict.assignment_token, "step-start");
    assert.notEqual(strictResponse.isError, true, strictResponse.content[0].text);
    const strictContext = JSON.parse(strictResponse.content[0].text);
    assert.notEqual(strictContext.execution.id, recovered.execution.id);
    assert.equal(strictContext.policy.require_clean_start, true);
    assert.equal(strictContext.next_action, "start-implementation");
    assert.equal(strictContext.context.code.content, undefined, "RT-17: a ready execution omits source by default");
    assert.ok(strictContext.omissions.includes("code.content"));
    assert.ok(strictContext.context.knowledge.results.some(({ revision_id }) => revision_id === decisionRevision));
    const explicitSource = run(
      "agent-context",
      task.id,
      "--assignment-token",
      strict.assignment_token,
      "--categories",
      "source",
    );
    assert.equal(explicitSource.context.code.content, "export const inventoryLimit = 9;\n");
    assert.equal(explicitSource.checkpoint.id, strictContext.checkpoint.id);
    const strictReviewer = run(
      "agent-assign",
      task.id,
      "--query",
      contextRequest.query,
      "--path",
      contextRequest.path,
      "--role",
      "review",
      "--command",
      command,
    );
    const waiting = run("agent-context", task.id, "--assignment-token", strictReviewer.assignment_token);
    assert.equal(waiting.next_action, "await-implementation");
    assert.equal(waiting.context.code.content, undefined);
    assert.equal(waiting.context.knowledge.results, undefined);
    assert.equal(waiting.context.ticket.specification_excerpt, undefined);
    assert.equal(waiting.plugins, undefined);
    assert.match((await move(strict.assignment_token)).content[0].text, /clean Git candidate/);
    assert.deepEqual(
      run("agent-evidence", task.id).transitions.map(({ action }) => action),
      ["opened"],
      "RT-11: the new approval has its own transition history",
    );
    await rm(policyFile);
    await writeFile(join(workspace, "inventory.js"), `${git("show", "HEAD:inventory.js")}\n`);
    const stillReady = run("agent-context", task.id, "--assignment-token", strict.assignment_token);
    assert.equal(stillReady.execution.id, strictContext.execution.id);
    assert.equal(stillReady.policy.context_by_stage, true, "RT-17: changing the file does not alter pinned defaults");
    assert.equal(stillReady.context.code.content, undefined);
    const startStrict = await move(strict.assignment_token);
    assert.notEqual(startStrict.isError, true, startStrict.content[0].text);
    const implementing = run("agent-context", task.id, "--assignment-token", strict.assignment_token);
    assert.equal(implementing.next_action, "implement");
    assert.equal(implementing.context.code.content, "export const inventoryLimit = 7;\n");
    const verifying = run("agent-context", task.id, "--assignment-token", strictReviewer.assignment_token);
    assert.equal(verifying.next_action, "verify");
    assert.equal(verifying.context.code.content, implementing.context.code.content);
    assert.equal(verifying.context.knowledge.results, undefined);
    assert.equal(verifying.plugins.capabilities["native-verification"], "ticket-check");

    const skills = join(workspace, ".agents", "skills");
    for (const name of ["stock-check", "ungranted", "oversized", "linked"]) {
      await mkdir(join(skills, name), { recursive: true });
    }
    const skillText = "# Check inventory\n[REDACTED]\n";
    await writeFile(join(skills, "stock-check", "SKILL.md"), "# Check inventory\nBearer simulated-secret\n");
    await writeFile(join(skills, "stock-check", "reference.md"), "reference-not-requested");
    await writeFile(join(skills, "ungranted", "SKILL.md"), "# Ungranted\n");
    await writeFile(join(skills, "oversized", "SKILL.md"), "x".repeat(8193));
    await symlink(join(skills, "ungranted", "SKILL.md"), join(skills, "linked", "SKILL.md"));
    const loadSkill = (name, assignment_token = strict.assignment_token) =>
      serverCall("ticket_assignment_skill", { assignment_token, name });
    const evidenceBeforeSkill = run("agent-evidence", task.id);
    assert.ok(!JSON.stringify(implementing).includes("# Check inventory"));
    const skill = await loadSkill("stock-check");
    assert.notEqual(skill.isError, true, skill.content[0].text);
    assert.deepEqual(JSON.parse(skill.content[0].text), {
      assignment_id: implementing.assignment.id,
      execution_id: implementing.execution.id,
      name: "stock-check",
      revision: createHash("sha256").update(skillText).digest("hex"),
      content: skillText,
    });
    await writeFile(join(skills, "stock-check", "SKILL.md"), "# Recheck inventory\n");
    const revisedSkill = await loadSkill("stock-check");
    assert.notEqual(revisedSkill.isError, true, revisedSkill.content[0].text);
    for (const [name, error] of [
      ["ungranted", /not allowed/],
      ["oversized", /byte limit/],
      ["linked", /regular installed skill/],
    ]) {
      const denied = await loadSkill(name);
      assert.equal(denied.isError, true);
      assert.match(denied.content[0].text, error);
    }
    const staleSkill = await loadSkill("stock-check", implementationAssignment.assignment_token);
    assert.equal(staleSkill.isError, true);
    assert.match(staleSkill.content[0].text, /does not authorize this ticket/);
    await writeFile(join(skills, "stock-check", "SKILL.md"), '"'.repeat(4096));
    const escaped = await loadSkill("stock-check");
    assert.equal(escaped.isError, true);
    assert.match(escaped.content[0].text, /byte limit/);
    const { skill_deliveries, skill_deliveries_truncated, ...remainingEvidence } = run("agent-evidence", task.id);
    const {
      skill_deliveries: initialDeliveries,
      skill_deliveries_truncated: initialTruncated,
      ...initialEvidence
    } = evidenceBeforeSkill;
    assert.deepEqual(initialDeliveries, []);
    assert.equal(initialTruncated, false);
    assert.deepEqual(remainingEvidence, initialEvidence);
    assert.equal(skill_deliveries_truncated, false);
    assert.deepEqual(
      skill_deliveries.map(({ id, created_at, ...delivery }) => {
        assert.ok(Number.isInteger(id));
        assert.ok(Number.isFinite(Date.parse(created_at)));
        return delivery;
      }),
      [
        [skill, skillText],
        [revisedSkill, "# Recheck inventory\n"],
      ].map(([response, text]) => ({
        assignment_id: implementing.assignment.id,
        name: "stock-check",
        revision: createHash("sha256").update(text).digest("hex"),
        response_bytes: Buffer.byteLength(response.content[0].text),
      })),
    );
    const mcpEvidence = await serverCall("ticket_agent_evidence", {});
    assert.notEqual(mcpEvidence.isError, true, mcpEvidence.content[0].text);
    assert.deepEqual(JSON.parse(mcpEvidence.content[0].text).skill_deliveries, skill_deliveries);

    await writeFile(join(skills, "stock-check", "SKILL.md"), "# Recheck inventory\n");
    for (let index = 0; index < 99; index++) {
      const delivery = await loadSkill("stock-check");
      assert.notEqual(delivery.isError, true, delivery.content[0].text);
    }
    const truncated = run("agent-evidence", task.id);
    assert.equal(truncated.skill_deliveries_truncated, true);
    assert.equal(truncated.skill_deliveries.length, 100);
    assert.deepEqual(truncated.skill_deliveries[0], skill_deliveries[1]);
  },
);

test("HTTP and MCP keep managed progress blocked on a zero-hit query without hooks", async (t) => {
  const { openWorkspaceDatabase } = await import("../../sdd/persistence/workspace-database.ts");
  const { createTicket, linkRevision, ticketWithGuidance } =
    await import("../../tickets/application/ticket-service.mjs");
  const { graphPromptContext } = await import("../../sdd/runtime/agent-runtime.mjs");
  const workspace = await mkdtemp(join(tmpdir(), "sdd-conflict-smoke-"));
  const env = {
    PATH: process.env.PATH,
    HOME: workspace,
    SDD_WORKSPACE: workspace,
    SDD_DB: join(workspace, "workspace.sqlite"),
    SDD_AGENT_WORKFLOW: "work",
    SDD_AGENT_CONTEXT: "current",
  };
  const db = openWorkspaceDatabase(env.SDD_DB);
  const server = localServer(t, workspace, env);
  const client = new Client({ name: "conflict-smoke", version: "1" });
  t.after(async () => {
    await client.close();
    await server.stop();
    db.close();
    await rm(workspace, { recursive: true, force: true });
  });
  const url = await server.ready;
  const group = createTicket(db, { type: "group", title: "Website" });
  const feature = createTicket(db, { type: "feature", title: "Articles", parent_id: group.id });
  const child = (type, title) => createTicket(db, { type, title, parent_id: feature.id });
  const task = child("task", "Layout");
  graphPromptContext(db, "Build SDD-" + task.id);
  const a = child("decision", "Grid");
  const b = child("decision", "Carousel");
  linkRevision(db, a.id, {
    from_revision_id: a.knowledge_revisions[0].revision_id,
    to_revision_id: b.knowledge_revisions[0].revision_id,
    link_type: "contradicts",
  });
  const base = new URL("/api/tickets/" + task.id + "/", url);
  const page = await (await request(new URL("knowledge-search?view=current&q=zxqnever&limit=1", base))).json();
  assert.deepEqual(page.heads, []);
  assert.equal(page.check.state, "blocked");
  const denied = await request(new URL("progress", base), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ percent: 100 }),
  });
  assert.equal(denied.ok, false);
  assert.match(await denied.text(), /conflict/i);
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [mcp, "--workspace"], cwd: workspace, env }),
  );
  const query = await client.callTool({
    name: "ticket_knowledge_search",
    arguments: { id: task.id, query: "zxqnever" },
  });
  assert.deepEqual(JSON.parse(query.content[0].text).check, page.check);
  const change = await client.callTool({
    name: "ticket_progress_log",
    arguments: { id: task.id, description: "Skip check", percent: 100 },
  });
  assert.equal(change.isError, true);
  assert.match(change.content[0].text, /conflict/i);
  assert.equal(ticketWithGuidance(db, task.id).progress_percent, task.progress_percent);
  const log = await (await request(new URL("/api/runtime/logs", url))).json();
  assert.deepEqual(
    log.events.map(({ event, outcome, reason }) => [event, outcome, reason]),
    [
      ["ticket_progress_log", "denied", "conflict-open"],
      ["ticket_knowledge_search", "blocked", "blocked"],
    ],
  );
});

test(
  "runtime feed observes isolated native and MCP decisions without exposing inputs",
  { timeout: 30000 },
  async (t) => {
    const workspace = await mkdtemp(join(tmpdir(), "sdd-log-"));
    const env = {
      PATH: process.env.PATH,
      HOME: workspace,
      SDD_WORKSPACE: workspace,
      SDD_DB: join(workspace, "test.sqlite"),
      SDD_AGENT_WORKFLOW: "work",
    };
    const server = localServer(t, workspace, env);
    const client = new Client({ name: "log-test", version: "1" });
    const url = await server.ready;
    const socket = io(url, { transports: ["websocket"] });
    t.after(async () => {
      socket.close();
      await client.close();
      await server.stop();
      await rm(workspace, { recursive: true, force: true });
    });
    const endpoint = new URL("/api/runtime/logs", url);
    assert.equal((await request(new URL("/runtime", url))).status, 200);
    const initial = await request(endpoint);
    assert.equal(initial.status, 200);
    assert.deepEqual((await initial.json()).events, []);
    assert.equal((await request(new URL("?after=-1", endpoint))).status, 400);
    if (!socket.connected) await once(socket, "connect", { signal: AbortSignal.timeout(4000) });
    socket.emit("runtime:watch", true);
    const changed = once(socket, "runtime:changed", { signal: AbortSignal.timeout(10000) });
    const secret = "private-canary-never-log";
    const hook = (payload, binding = {}) =>
      JSON.parse(
        execFileSync(process.execPath, [cli, "agent-hooks", "dispatch", "--harness", "codex"], {
          cwd: workspace,
          env: { ...env, ...binding },
          input: JSON.stringify({ ...payload, session_id: secret }),
          encoding: "utf8",
        }),
      );
    const injected = hook({ hook_event_name: "UserPromptSubmit", prompt: secret });
    assert.ok(injected.hookSpecificOutput);
    await changed;
    const first = (await (await request(endpoint)).json()).events[0];
    assert.equal(first.source, "codex");
    assert.equal(first.event, "prompt");
    assert.equal(first.outcome, "injected");
    const binding = { SDD_AGENT_TICKET_ID: "42", SDD_ASSIGNMENT_TOKEN: "A".repeat(43) };
    const denial = hook(
      {
        hook_event_name: "PreToolUse",
        tool_name: "mcp__sdd_workspace__ticket_move",
        tool_input: { id: 43, status: "in_progress" },
      },
      binding,
    );
    assert.equal(denial.hookSpecificOutput.permissionDecision, "deny");
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [mcp, "--workspace"], cwd: workspace, env }),
    );
    const result = await client.callTool({ name: "ticket_knowledge_search", arguments: { id: 42, query: secret } });
    assert.ok(!result.isError);
    const missing = await client.callTool({ name: "ticket_get", arguments: { id: 42 } });
    assert.ok(missing.isError);
    const { events } = await (await request(new URL("?after=" + first.id, endpoint))).json();
    assert.deepEqual(
      events.map((e) => [e.source, e.event, e.outcome, e.ticket_id]),
      [
        ["mcp", "ticket_get", "denied", 42],
        ["mcp", "ticket_knowledge_search", "ok", 42],
        ["codex", "before-action", "denied", 42],
      ],
    );
    assert.equal(events[2].action, "start-implementation");
    for (const [index, event] of [first, ...events].entries()) {
      assert.equal(Object.hasOwn(event, "output"), false);
      const detail = await request(new URL(endpoint + "/" + event.id));
      assert.equal(detail.status, 200);
      assert.equal(detail.headers.get("cache-control"), "no-store");
      assert.deepEqual((await detail.json()).output, [injected, missing, result, denial][index]);
    }
    assert.equal((await request(new URL(endpoint + "/99999"))).status, 404);
    for (const e of [first, ...events]) {
      assert.ok(e.duration_ms >= 0);
      assert.doesNotMatch(JSON.stringify(e), /private-canary|AAAAAAA|assignment_token/);
    }
  },
);

test("board approval refreshes the latest managed plan after a source change and rejects stale clicks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sdd-board-approval-"));
  const env = { ...process.env, SDD_WORKSPACE: root, SDD_DB: join(root, "workspace.sqlite") };
  const server = localServer(t, root, env);
  t.after(async () => {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  });
  const url = await server.ready;
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", ...args],
      { cwd: root },
    );
  const source = join(root, "source.js");
  git("init", "-q");
  await writeFile(source, "export const max = 1;");
  git("add", "source.js");
  git("commit", "-qm", "base");
  const run = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "ticket", ...args, "--json"], {
        cwd: root,
        env: { ...env, SDD_AGENT_WORKFLOW: "work" },
        encoding: "utf8",
      }),
    );
  const group = run("create", "--type", "group", "--title", "Inventory");
  const feature = run("create", "--type", "feature", "--parent-id", String(group.id), "--title", "Limits");
  const child = (...args) => run("create", "--parent-id", String(feature.id), ...args);
  const id = String(child("--type", "task", "--title", "Increase limit").id);
  const load = () => run("agent-context", id, "--role", "planning", "--query", "limit", "--path", "source.js");
  load();
  run("update", id, "--specification", "Increase the limit", "--execution-plan", "- [ ] Test limit");
  load();
  const latest = run("update", id, "--execution-plan", "- [ ] Test limit 2", "--revision-reason", "Specify limit");
  assert.equal(latest.plan_version, 2);
  await writeFile(source, "export const max = 2;");
  git("commit", "-qam", "implementation");
  const approve = (version) =>
    request(new URL("/api/tickets/" + id + "/approve", url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan_version: version }),
    });
  const stale = await approve(1);
  assert.equal(stale.ok, false);
  assert.match(await stale.text(), /plan version changed/i);
  await rm(source);
  const unavailable = await approve(2);
  assert.equal(unavailable.ok, false);
  assert.match(await unavailable.text(), /provenance is unavailable/i);
  assert.equal(run("get", id).user_reviewed, false);
  git("restore", "source.js");
  const response = await approve(2);
  const approved = await response.json();
  assert.ok(response.ok, approved.error);
  assert.equal(approved.user_reviewed, true);
  assert.equal(approved.approved_knowledge_revision_id, latest.knowledge_revisions[0].revision_id);
  const event = approved.events.find((e) => e.type === "ticket.approval_context_checked");
  assert.equal(event.payload.head, git("rev-parse", "HEAD").toString().trim());
  assert.equal(event.payload.knowledge_revision_id, approved.approved_knowledge_revision_id);

  load();
  const next = run("update", id, "--execution-plan", "- [ ] Test limit 3", "--revision-reason", "Increase again");
  const constraint = child("--type", "decision", "--title", "Capacity policy", "--raw-requirement", "x".repeat(4000));
  const link = (type) =>
    run(
      "link-revision",
      id,
      "--from-revision-id",
      String(next.knowledge_revisions[0].revision_id),
      "--to-revision-id",
      String(constraint.knowledge_revisions[0].revision_id),
      "--link-type",
      type,
    );
  const denied = async (message) => {
    const result = await approve(3);
    assert.equal(result.ok, false);
    assert.match(await result.text(), message);
    const ticket = run("get", id);
    assert.equal(ticket.user_reviewed, false);
    assert.equal(ticket.events.filter((e) => e.type === "ticket.approval_context_checked").length, 1);
  };
  await denied(/conflict assessment/i);
  assert.equal(load().planning_evidence.complete, false);
  await denied(/incomplete/i);
  link("contradicts");
  await denied(/unresolved graph conflict/i);
});
