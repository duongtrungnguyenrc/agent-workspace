import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../cli/sdd.mjs", import.meta.url));
const sdd = fileURLToPath(new URL("../cli/sdd.mjs", import.meta.url));
const mcp = fileURLToPath(new URL("../sdd/mcp.mjs", import.meta.url));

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

test(
  "the installed CLI, local API and built Kanban share a SQLite workspace",
  { timeout: process.platform === "win32" ? 240_000 : 120_000 },
  async (t) => {
    const workspace = await mkdtemp(join(tmpdir(), "sdd-smoke-"));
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
        await rm(workspace, { recursive: true, force: true });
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
    assert.match(await tickets.text(), new RegExp(title));

    const kanban = await request(url, { signal: t.signal });
    assert.equal(kanban.status, 200);
    assert.match(await kanban.text(), /<div id="root">/);

    const fixture = fileURLToPath(new URL("../sdd/fixtures/.sdd/ticket-to-delivery.json", import.meta.url));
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

    offline("init", "--project", project);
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
      "source_import",
      "work_item_create",
      "proposal_stage",
      "workflow_start",
      "workflow_status",
    ])
      assert.ok(tools.has(tool), tool);
    for (const tool of ["workflow_submit", "proposal_approve", "workflow_answer"]) assert.ok(!tools.has(tool), tool);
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

    const missingContext = await request(`${route.href}/runs/${started.id}/context/replay`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(revisedSource.snapshot.ref),
      signal: t.signal,
    });
    assert.equal(missingContext.status, 404);
    assert.equal((await missingContext.json()).error.code, "not_found");
    const reviewShell = await request(new URL("/sdd/reviews", url), {
      signal: t.signal,
    });
    assert.equal(reviewShell.status, 200);
    assert.match(await reviewShell.text(), /<div id="root">/);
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
