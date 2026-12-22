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
const sdd = fileURLToPath(new URL("../../cli/sdd.mjs", import.meta.url));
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
  const run = (...args) =>
    JSON.parse(execFileSync(process.execPath, [cli, "ticket", ...args, "--json"], { cwd: workspace, env }));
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
  assert.equal(
    (await get("ticket_request_review", { id: task.id, description: "Smoke test passed" })).local_review,
    "requested",
  );
  run("local-review", task.id, "--status", "confirmed");
  assert.equal((await get("ticket_move", move("in_review"))).status, "in_review");
  const persisted = run("get", task.id);
  assert.equal(persisted.status, "in_review");
  assert.equal(persisted.events.at(-1).payload.description, "Move to in_review");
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

    const sddCommand = (command, ...args) =>
      spawnSync(process.execPath, [sdd, command, ...args, "--json"], {
        cwd: workspace,
        env,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
      });
    const offline = (...args) => {
      const result = sddCommand(...args);
      assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout.slice(0, 2000));
      return JSON.parse(result.stdout);
    };
    const credentialFile = join(workspace, "test-session.json");
    const online = (command, ...args) =>
      offline(command, "--server", url, "--credential-file", credentialFile, ...args);
    const project = "smoke-project";
    const schema = offline("api-schema");
    assert.equal(schema.openapi, "3.1.0");
    assert.equal(schema.paths["/api/sdd/v0/projects/{projectId}/runs"].post.operationId, "startRun");
    assert.equal(schema.components.securitySchemes.LocalBearer.scheme, "bearer");
    const route = new URL(`/api/sdd/v0/projects/${project}`, url);
    const unauthenticated = await request(route, { signal: t.signal });
    assert.equal(unauthenticated.status, 401);
    const denied = await unauthenticated.json();
    assert.equal(denied.error.code, "unauthenticated");
    assert.equal(denied.error.correlationId, unauthenticated.headers.get("x-correlation-id"));

    const browser = (path = "", options = {}) =>
      request(new URL(`/api/sdd/v0/workspace${path}`, url), { signal: t.signal, ...options });
    const uninitialized = await browser();
    assert.equal(uninitialized.status, 200, "a fresh workspace opens directly without setup");
    assert.equal((await uninitialized.json()).projectId, project);
    assert.equal((await browser("/reviews")).status, 200);
    assert.equal((await browser("/notifications")).status, 200);
    assert.deepEqual(await (await browser("/knowledge/overview")).json(), { nodes: [], relationships: [] });
    const workspaceDb = new DatabaseSync(env.SDD_DB, { readOnly: true });
    try {
      assert.equal(workspaceDb.prepare("SELECT COUNT(*) AS count FROM sdd_local_human_credentials").get().count, 0);
    } finally {
      workspaceDb.close();
    }

    offline("init", "--project", project);
    const workspaceProject = await browser();
    assert.equal(workspaceProject.status, 200, "the configured project opens without a browser credential");
    assert.equal((await workspaceProject.json()).projectId, project);
    const knowledgeRequest = {
      method: "POST",
      headers: { Origin: url, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "workspace search" }),
    };
    assert.equal((await browser("/knowledge/retrieve", knowledgeRequest)).status, 200);
    assert.equal(
      (await browser("/knowledge/retrieve", { ...knowledgeRequest, headers: { "Content-Type": "application/json" } }))
        .status,
      403,
    );
    assert.equal(
      (
        await browser("/knowledge/retrieve", {
          ...knowledgeRequest,
          headers: { ...knowledgeRequest.headers, Origin: "https://untrusted.invalid" },
        })
      ).status,
      403,
    );
    assert.equal((await browser("/other/knowledge/retrieve", knowledgeRequest)).status, 404);
    assert.equal((await browser("/session/revoke", knowledgeRequest)).status, 404);
    assert.equal((await request(route, { signal: t.signal })).status, 401);

    // Exercise an actual human wait/answer through HTTP. The full starter
    // workflow runs with a fake executor in the SQLite integration suite.
    await writeFile(
      join(workspace, ".sdd/workflows/ticket-to-delivery.yaml"),
      `
schemaVersion: 0
id: ticket-to-delivery
revision: 2
start: review
steps:
  - id: review
    action: review
    control: {kind: human_review, assignee: "smoke-project:member:reviewer"}
    transitions:
      - to: finished
        condition: approvalAccepted
  - id: finished
    action: finished
    terminal: succeeded
`,
    );
    const owner = offline("bootstrap", "--credential-file", credentialFile);
    assert.deepEqual(Object.keys(owner).sort(), ["actorId", "credentialFile", "expiresAt", "projectId"]);
    await assertPrivatePosixMode(owner.credentialFile);
    const { token } = JSON.parse(await readFile(owner.credentialFile, "utf8"));
    const headers = { Authorization: `Bearer ${token}` };
    const missingArtifact = await request(`${route.href}/artifacts/inspect`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "missing",
        revision: 1,
        contentHash: "a".repeat(64),
      }),
      signal: t.signal,
    });
    assert.equal(missingArtifact.status, 404);
    assert.equal((await missingArtifact.json()).error.code, "not_found");
    const wrongOrigin = await request(route, {
      headers: { ...headers, Origin: "https://untrusted.invalid" },
      signal: t.signal,
    });
    assert.equal(wrongOrigin.status, 403);
    const wrongProject = await request(new URL("/api/sdd/v0/projects/other", url), { headers, signal: t.signal });
    assert.equal(wrongProject.status, 403);
    assert.equal(online("login").active, null);
    const staged = online("sync");
    assert.equal(online("status").active, null);
    assert.deepEqual(online("activate"), staged);

    const developerMcpFile = join(workspace, "mcp-developer.json");
    const viewerMcpFile = join(workspace, "mcp-viewer.json");
    for (const [role, file] of [
      ["developer", developerMcpFile],
      ["viewer", viewerMcpFile],
    ]) {
      offline(
        "member-session",
        "--credential-file",
        credentialFile,
        "--member",
        `mcp-${role}`,
        "--role",
        role,
        "--output",
        file,
      );
    }
    async function connectProjectMcp(file) {
      const client = new Client({ name: "sdd-smoke", version: "1" });
      t.after(() => client.close());
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: ["--no-warnings=ExperimentalWarning", mcp, "--credential-file", file, "--server", url],
          stderr: "pipe",
        }),
      );
      return client;
    }
    const agent = await connectProjectMcp(developerMcpFile);
    const viewer = await connectProjectMcp(viewerMcpFile);
    const tools = new Set((await agent.listTools()).tools.map(({ name }) => name));
    for (const tool of [
      "space_search",
      "space_neighbors",
      "space_get",
      "space_propose_claim",
      "space_propose_link",
      "source_import",
      "work_item_create",
      "proposal_stage",
      "workflow_start",
      "workflow_status",
    ])
      assert.ok(tools.has(tool), tool);
    for (const tool of [
      "workflow_submit",
      "proposal_approve",
      "workflow_answer",
      "confirm_claim",
      "confirm_decision_link",
    ])
      assert.ok(!tools.has(tool), tool);
    function decodeTool(result) {
      return JSON.parse(result.content[0].text);
    }
    async function agentCall(name, args = {}) {
      const result = await agent.callTool({ name, arguments: args });
      assert.ok(!result.isError, result.content[0]?.text);
      return decodeTool(result);
    }
    assert.equal((await agentCall("project_status")).actorId, "smoke-project:member:mcp-developer");
    const mcpSource = await agentCall("source_import", {
      key: "mcp-source",
      title: "MCP source",
      text: "An agent can gather project requirements.",
    });
    assert.equal(
      (await agentCall("source_inspect", mcpSource.snapshot.ref)).snapshot.ref.id,
      mcpSource.snapshot.ref.id,
    );
    const forbidden = await viewer.callTool({
      name: "work_item_create",
      arguments: { id: "viewer-write", title: "Forbidden", description: "No write permission" },
    });
    assert.equal(forbidden.isError, true);
    assert.equal(decodeTool(forbidden).error.code, "forbidden");
    const wrongProjectMcp = await agent.callTool({ name: "project_status", arguments: { projectId: "other" } });
    assert.equal(wrongProjectMcp.isError, true);
    const input = join(workspace, "sdd-input.json");
    const writeInput = async (body) => writeFile(input, JSON.stringify(body));
    await writeInput({ key: "pilot-source", title: "Pilot source" });
    const sourceFile = join(workspace, "pilot.txt");
    await writeFile(sourceFile, "Original requirement.\n");
    const source = online("source-import", "--input", input, "--source-file", sourceFile);
    assert.equal(source.changed, true);
    assert.equal(source.snapshot.locator, "file:pilot.txt");
    assert.equal(source.trust, "source_observation");
    assert.deepEqual(online("source-import", "--input", input, "--source-file", sourceFile), {
      ...source,
      changed: false,
    });
    await writeFile(sourceFile, "Revised requirement.\n");
    const revisedSource = online("source-import", "--input", input, "--source-file", sourceFile);
    assert.equal(revisedSource.snapshot.ref.revision, 2);
    await writeInput(source.snapshot.ref);
    const inspected = online("source-inspect", "--input", input);
    assert.equal(inspected.text, "Original requirement.\n");
    assert.equal(inspected.freshness, "stale");
    const [change] = online("changes").changes;
    assert.deepEqual(change.before, source.snapshot.ref);
    assert.deepEqual(change.after, revisedSource.snapshot.ref);
    assert.equal(change.canReview, true);
    assert.deepEqual(online("change-attention"), { pending: 1 });
    assert.deepEqual(online("changes", "--filter", "reviewable").changes, [change]);
    await writeInput({
      after: change.after,
      decision: "reviewed",
      rationale: "Reviewed the source update",
    });
    const reviewedChange = online("review-change", "--change", change.id, "--input", input);
    assert.equal(reviewedChange.canReview, false);
    assert.equal(reviewedChange.resolution.rationale, "Reviewed the source update");
    assert.deepEqual(online("change-attention"), { pending: 0 });
    assert.deepEqual(online("changes", "--filter", "open").changes, []);
    assert.deepEqual(online("changes", "--filter", "resolved").changes, [reviewedChange]);
    await writeInput({
      id: "smoke-work",
      title: "Local Work Item",
      description: "Test an authenticated workflow",
      sources: [revisedSource.snapshot.ref],
    });
    const work = await agentCall("work_item_create", JSON.parse(await readFile(input, "utf8")));
    assert.equal(work.description, "Test an authenticated workflow");
    assert.deepEqual(online("work-item", "--input", input), work);
    const matches = online("search", "--query", "Local Work");
    assert.deepEqual(
      matches.map(({ ref }) => ref),
      [work.ref],
    );
    assert.equal(matches[0].description, undefined);
    await writeInput({ query: "authenticated", kind: "work_item" });
    const retrieved = await agentCall("space_search", JSON.parse(await readFile(input, "utf8")));
    assert.equal(retrieved.nextOffset, null);
    assert.equal(retrieved.matches.length, 1);
    assert.deepEqual(retrieved.matches[0].record, {
      type: "entity",
      entity: work,
    });
    const browserRetrieval = await browser("/knowledge/retrieve", {
      ...knowledgeRequest,
      body: JSON.stringify({ query: "authenticated", kind: "work_item" }),
    });
    assert.equal(browserRetrieval.status, 200);
    assert.deepEqual(await browserRetrieval.json(), retrieved);
    const overview = await browser("/knowledge/overview");
    assert.equal(overview.status, 200);
    assert.ok((await overview.json()).nodes.some((node) => node.ref.id === work.ref.id));
    const workItemDetail = await browser("/work-items/inspect", {
      ...knowledgeRequest,
      body: JSON.stringify(work.ref),
    });
    assert.equal(workItemDetail.status, 200);
    assert.deepEqual(await workItemDetail.json(), { item: work, runs: [] });
    assert.equal(
      (
        await browser("/work-items/inspect", {
          ...knowledgeRequest,
          body: JSON.stringify({ ...work.ref, revision: work.ref.revision + 1 }),
        })
      ).status,
      404,
    );
    assert.equal(
      (await request(new URL("/api/sdd/v0/projects/other/knowledge/overview", url), { headers })).status,
      403,
    );
    const wrongRetrieval = await request(new URL("/api/sdd/v0/projects/other/knowledge/retrieve", url), {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "authenticated" }),
      signal: t.signal,
    });
    assert.equal(wrongRetrieval.status, 403);
    await writeInput({
      start: work.ref.id,
      predicates: ["depends_on"],
      depth: 2,
    });
    assert.deepEqual(online("traverse", "--input", input), {
      matches: [],
      truncated: false,
    });

    await writeInput({
      id: "smoke-draft",
      revision: 1,
      proposal: {
        schemaVersion: 0,
        kind: "agent_ticket",
        workItem: work.ref,
        solution: "Review local work",
        citations: [],
        repositoryObservations: [],
        graphReferences: [],
        assumptions: [],
        conflicts: [],
        risks: [],
        acceptanceCriteria: ["Review completes"],
        verificationPlan: ["Inspect the state"],
        executionPlan: ["Start the workflow"],
      },
    });
    const draft = await agentCall("proposal_stage", JSON.parse(await readFile(input, "utf8")));
    const waitingBoard = await request(`${route.href}/reviews`, {
      headers,
      signal: t.signal,
    });
    assert.equal(waitingBoard.status, 200);
    assert.ok((await waitingBoard.json()).unstarted.some(({ ref }) => ref.id === work.ref.id));
    await writeInput({ decision: "approve", reviewed: draft.ref });
    const executable = online("approve", "--input", input);
    assert.deepEqual(executable.approvedAgentTicket, draft.ref);

    await writeInput({
      workflowId: "ticket-to-delivery",
      workItem: work.ref,
      requestId: "first-run",
    });
    const runInput = JSON.parse(await readFile(input, "utf8"));
    const started = await agentCall("workflow_start", runInput);
    assert.equal((await agentCall("workflow_start", runInput)).id, started.id);
    assert.equal((await agentCall("workflow_status", { runId: started.id })).run.id, started.id);
    assert.equal(
      (await agentCall("workflow_review", { runId: started.id })).assignment.assignee,
      "smoke-project:member:reviewer",
    );
    assert.equal(
      offline("member-revoke", "--credential-file", credentialFile, "--member", "mcp-developer").revokedSessions,
      1,
    );
    const revokedMcp = await agent.callTool({ name: "project_status", arguments: {} });
    assert.equal(revokedMcp.isError, true);
    assert.equal(decodeTool(revokedMcp).error.code, "unauthenticated");
    assert.equal(started.state, "waiting_human");
    const linkedWorkItem = await browser("/work-items/inspect", {
      ...knowledgeRequest,
      body: JSON.stringify(work.ref),
    });
    assert.equal(linkedWorkItem.status, 200);
    assert.deepEqual(await linkedWorkItem.json(), { item: work, runs: [{ id: started.id, state: started.state }] });

    const missingContext = await request(`${route.href}/runs/${started.id}/context/replay`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(revisedSource.snapshot.ref),
      signal: t.signal,
    });
    assert.equal(missingContext.status, 404);
    assert.equal((await missingContext.json()).error.code, "not_found");
    for (const page of ["/sdd/reviews", "/sdd/runs", "/sdd/knowledge"]) {
      const shell = await request(new URL(page, url), { signal: t.signal });
      assert.equal(shell.status, 200, page);
      assert.match(await shell.text(), /<div id="root">/);
    }
    const inboxResponse = await request(`${route.href}/reviews`, {
      headers,
      signal: t.signal,
    });
    assert.equal(inboxResponse.status, 200);
    const inbox = await inboxResponse.json();
    assert.equal(inbox.runs[0].run.id, started.id);
    assert.equal(inbox.runs[0].stage, "needs_approval");
    assert.equal(
      inbox.unstarted.some(({ ref }) => ref.id === work.ref.id),
      false,
    );
    const reviewResponse = await request(`${route.href}/runs/${started.id}/review`, { headers, signal: t.signal });
    assert.equal(reviewResponse.status, 200);
    const reviewed = await reviewResponse.json();
    assert.equal(reviewed.canAnswer, false);
    assert.equal(reviewed.assignment.assignee, "smoke-project:member:reviewer");
    assert.equal(reviewed.drafts[0].ref.contentHash, draft.ref.contentHash);

    const reviewerFile = join(workspace, "reviewer.json");
    const developerFile = join(workspace, "developer.json");
    const issueMember = (name, role, output) =>
      offline(
        "member-session",
        "--credential-file",
        credentialFile,
        "--member",
        name,
        "--role",
        role,
        "--output",
        output,
      );
    const reviewerMember = issueMember("reviewer", "approver", reviewerFile);
    const developerMember = issueMember("dev", "developer", developerFile);
    assert.equal(reviewerMember.actorId, reviewed.assignment.assignee);
    assert.equal(developerMember.role, "developer");
    await assertPrivatePosixMode(reviewerFile);
    assert.equal(Object.hasOwn(reviewerMember, "token"), false);
    const reviewerToken = JSON.parse(await readFile(reviewerFile, "utf8")).token;
    const developerToken = JSON.parse(await readFile(developerFile, "utf8")).token;
    const memberHeaders = (bearer) => ({
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
    });
    const memberDenied = sddCommand(
      "member-session",
      "--credential-file",
      developerFile,
      "--member",
      "other",
      "--role",
      "approver",
      "--output",
      join(workspace, "denied.json"),
    );
    assert.notEqual(memberDenied.status, 0);
    assert.match(memberDenied.stdout, /requires a current project administrator/);
    const cannotChangeRole = sddCommand(
      "member-session",
      "--credential-file",
      credentialFile,
      "--member",
      "dev",
      "--role",
      "approver",
      "--output",
      join(workspace, "new-developer.json"),
    );
    assert.notEqual(cannotChangeRole.status, 0);
    assert.match(cannotChangeRole.stdout, /must be active and have the requested role/);
    const confirmation = {
      id: "smoke-claim",
      proposal: {
        schemaVersion: 0,
        subject: work.ref,
        statement: "Use the revised requirement for this workflow",
        truthDomain: "intent",
        comparison: {
          key: "requires-review",
          basis: "local-pilot",
          value: true,
        },
        provenance: [{ snapshot: revisedSource.snapshot.ref, locator: "pilot.txt" }],
      },
    };
    const confirmRequest = (bearer) =>
      request(`${route.href}/knowledge/claims/confirm`, {
        method: "POST",
        headers: memberHeaders(bearer),
        body: JSON.stringify(confirmation),
        signal: t.signal,
      });
    assert.equal((await confirmRequest(developerToken)).status, 403);
    const acceptedClaim = await confirmRequest(reviewerToken);
    assert.equal(acceptedClaim.status, 200);
    const confirmed = await acceptedClaim.json();
    assert.equal(confirmed.epistemicStatus, "confirmed");
    assert.equal(confirmed.comparison.value, true);

    const memberReview = await request(`${route.href}/runs/${started.id}/review`, {
      headers: memberHeaders(reviewerToken),
      signal: t.signal,
    });
    assert.equal((await memberReview.json()).canAnswer, true);

    const before = online("status", "--run", started.id);
    const diagnostic = online("diagnostics");
    assert.equal(diagnostic.workflow.waitingHuman, 1);
    assert.equal(diagnostic.workflow.expiredLeases, 0);
    await writeInput({
      checkpoint: {
        runId: started.id,
        step: started.ordinal,
        version: started.version,
      },
      requestId: "answer-once",
      decision: "approve",
      rationale: "Checked the run and its review checkpoint",
    });
    const answerRequest = (bearer) =>
      request(`${route.href}/runs/${started.id}/answer`, {
        method: "POST",
        headers: memberHeaders(bearer),
        body: answerPayload,
        signal: t.signal,
      });
    const answerPayload = await readFile(input, "utf8");
    assert.equal((await answerRequest(developerToken)).status, 403);
    assert.equal((await answerRequest(token)).status, 403);
    const auditUrl = `${route.href}/runs/${started.id}/policy/decisions`;
    assert.equal(
      (
        await request(auditUrl, {
          headers: memberHeaders(developerToken),
          signal: t.signal,
        })
      ).status,
      403,
    );
    const policyAudit = await request(auditUrl, { headers, signal: t.signal });
    assert.equal(policyAudit.status, 200);
    assert.deepEqual(await policyAudit.json(), {
      decisions: [],
      nextAfter: null,
    });
    const memberAnswer = await answerRequest(reviewerToken);
    assert.equal(memberAnswer.status, 200);
    const answered = await memberAnswer.json();
    assert.equal(answered.state, "succeeded");
    assert.deepEqual(await (await answerRequest(reviewerToken)).json(), answered);
    const events = online("status", "--run", started.id).events;
    assert.equal(events.find(({ type }) => type === "approval.approve")?.actorId, reviewerMember.actorId);

    assert.equal(
      offline("member-revoke", "--credential-file", credentialFile, "--member", "reviewer").revokedSessions,
      1,
    );
    assert.equal((await answerRequest(reviewerToken)).status, 401);
    const auditDb = new DatabaseSync(env.SDD_DB, { readOnly: true });
    try {
      const entries = auditDb
        .prepare(
          "SELECT actor, action, detail FROM workspace_audit_events WHERE action LIKE 'sdd.identity.%' ORDER BY id",
        )
        .all();
      assert.deepEqual(
        entries
          .filter(({ detail }) => !JSON.parse(detail).memberActorId?.includes(":mcp-"))
          .map(({ action }) => action),
        [
          "sdd.identity.member_session_issued",
          "sdd.identity.member_session_issued",
          "sdd.identity.member_sessions_revoked",
        ],
      );
      const reviewerAudit = entries.find(({ detail }) => JSON.parse(detail).memberActorId === reviewerMember.actorId);
      assert.equal(reviewerAudit.actor, owner.actorId);
      assert.ok(!entries.some(({ detail }) => detail.includes(reviewerToken) || detail.includes(developerToken)));
    } finally {
      auditDb.close();
    }
    assert.equal(online("status", "--run", started.id, "--after", String(before.events[0].sequence)).events.length, 1);

    const kind = await request(new URL(`${route.href}/work-items`), {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "unsafe",
        title: "Secret input",
        description: token,
      }),
      signal: t.signal,
    });
    assert.equal(kind.status, 400);
    assert.ok(!(await kind.text()).includes(token));
    assert.deepEqual(online("logout"), { revoked: true });
    assert.equal((await request(route, { headers, signal: t.signal })).status, 401);
  },
);
