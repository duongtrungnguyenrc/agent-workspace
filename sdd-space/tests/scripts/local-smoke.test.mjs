import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { io } from "socket.io-client";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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
  assert.equal((await call("ticket_move", move("closed"))).isError, true);
  assert.equal((await call("ticket_update", { id: task.id, type: "group", user_reviewed: true })).isError, true);
  assert.equal(run("get", task.id).status, "open");
  run("approve", task.id);
  assert.equal((await call("ticket_move", move("closed"))).isError, true, "planning cannot skip local review");
  const pr = { id: task.id, pr_status: "open", description: "Record delivery" };
  assert.equal((await call("ticket_pr", pr)).isError, true, "planning cannot record delivery before local review");
  assert.equal((await call("ticket_move", move("in_progress", { workflow: "clarification" }))).isError, true);
  assert.equal(
    (await get("ticket_move", move("in_progress", { workflow: "task-implementation" }))).status,
    "in_progress",
  );
  assert.equal((await call("ticket_move", move("in_review"))).isError, true);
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
  assert.equal(requested.local_review, "requested");
  assert.equal(requested.review_path, `/tickets/${task.id}`);
  assert.equal((await get("ticket_get", { id: task.id })).local_review_candidate, null);
  run("local-review", task.id, "--status", "confirmed", "--verification-event-id", String(proof.event_id));
  assert.equal((await get("ticket_move", move("in_review"))).status, "in_review");
  const persisted = run("get", task.id);
  assert.equal(persisted.status, "in_review");
  assert.equal(persisted.events.at(-1).payload.description, "Move to in_review");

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

    const server = spawn(process.execPath, [cli, "serve", "--host", "127.0.0.1", "--port", "0"], {
      cwd: workspace,
      env,
    });
    const closed = once(server, "close");
    t.after(async () => {
      server.kill();
      try {
        await closed;
      } finally {
        await rm(temporaryRoot, { recursive: true, force: true });
      }
    });

    let output = "";
    server.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const url = await new Promise((resolve, reject) => {
      server.stdout.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/SDD Space running at (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) resolve(match[1]);
      });
      server.once("error", reject);
      server.once("close", () => reject(new Error(output)));
      t.signal.addEventListener("abort", () => reject(t.signal.reason), {
        once: true,
      });
    });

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
