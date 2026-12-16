import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error Legacy workspace entry point is JavaScript.
import { openDb } from "../../cli/domain.mjs";
import { createCredentialVault } from "../../server/security/vault.ts";
import { initProject } from "../filesystem/init-project.ts";
import {
  restrictJiraIssue,
  syncJiraIssue,
} from "../interfaces/jira-source-sync.ts";
import { createKnowledgeProvenanceStore } from "./knowledge-provenance.ts";
import { createKnowledgeRetrieval } from "./knowledge-retrieval.ts";
import { createLocalHumanCredentials } from "./local-human-credentials.ts";
import { createSourceImports } from "./source-imports.ts";
import {
  createJiraSourceConnector,
  withJiraSource,
} from "../interfaces/jira-mcp-source.ts";
import { SourceConnectorError } from "../application/source-connector.ts";

const config = {
  id: "jira-sandbox",
  credentialRef: "jira-service-key",
  cloudId: "sandbox-tenant",
  jiraProject: "PILOT",
  site: "https://example.atlassian.net",
  permissionScope: ["internal"],
};
const issue = {
  key: "PILOT-7",
  fields: {
    summary: "Ship reconciliation",
    description: { type: "doc", password: "embedded-value" },
    updated: "2026-12-15T01:00:00.000+0000",
    status: { name: "Open" },
    project: { key: "PILOT" },
    attachment: [{ filename: "decision.txt" }],
  },
};

test("Jira source pins project and provenance, handles search pages, and uses read tools only", async () => {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const connector = createJiraSourceConnector(config, async (tool, args) => {
    calls.push({ tool, args });
    if (tool === "getJiraIssue") return issue;
    return args.nextPageToken
      ? { issues: [], isLast: true }
      : { issues: [issue], nextPageToken: "opaque-page", isLast: false };
  });
  const { signal } = new AbortController();
  const fetched = await connector.fetch("PILOT-7", signal);
  const source = connector.normalize(fetched);
  assert.equal(source.locator, "https://example.atlassian.net/browse/PILOT-7");
  assert.equal(source.upstreamRevision, issue.fields.updated);
  assert.deepEqual(source.permissionScope, ["internal"]);
  assert.match(source.text, /REDACTED/);
  assert.doesNotMatch(source.text, /embedded-value/);
  await assert.rejects(
    connector.fetch("PRIVATE-7", signal),
    (error) =>
      error instanceof SourceConnectorError && error.code === "not_found",
  );

  const first = await connector.search(
    'reconciliation" OR project = PRIVATE',
    undefined,
    signal,
  );
  assert.equal(first.nextCursor, "opaque-page");
  const second = await connector.search(
    "reconciliation",
    first.nextCursor,
    signal,
  );
  assert.equal(second.nextCursor, undefined);
  assert.equal(second.items.length, 0);
  const changes = await connector.listChanges(undefined, signal);
  assert.deepEqual(changes.items, [
    {
      key: "PILOT-7",
      operation: "updated",
      upstreamRevision: issue.fields.updated,
    },
  ]);
  assert.deepEqual(
    calls.map(({ tool }) => tool),
    [
      "getJiraIssue",
      "searchJiraIssuesUsingJql",
      "searchJiraIssuesUsingJql",
      "searchJiraIssuesUsingJql",
    ],
  );
  assert.match(
    String(calls[1].args.jql),
    /^project = "PILOT" AND text ~ "reconciliation OR project PRIVATE" ORDER BY/,
  );
  assert.equal(calls[2].args.nextPageToken, "opaque-page");
});

test("Jira source rejects responses for a different project", async () => {
  const connector = createJiraSourceConnector(config, async () => ({
    ...issue,
    key: "PRIVATE-9",
  }));
  await assert.rejects(
    connector.fetch("PILOT-7", new AbortController().signal),
    (error) =>
      error instanceof SourceConnectorError &&
      error.code === "invalid_response",
  );
});

test("the outbound Jira MCP client discovers tools, retries a rate limit, and maps expired authorization", async () => {
  const vault = {
    async withCredential<T>(ref: string, action: (key: string) => Promise<T>) {
      assert.equal(ref, config.credentialRef);
      return action("test-atlassian-service-key");
    },
  };
  const methods: string[] = [];
  let expire = false;
  let requests = 0;
  const fetch = async (url: string | URL, init?: RequestInit) => {
    assert.equal(String(url), "https://mcp.atlassian.com/v2/mcp");
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bearer test-atlassian-service-key",
    );
    assert.equal(init?.redirect, "error");
    const input = JSON.parse(String(init?.body));
    methods.push(input.method);
    const reply = (result: unknown) =>
      Response.json({
        jsonrpc: "2.0",
        id: input.id,
        result,
      });
    if (expire) return new Response("expired", { status: 401 });
    if (input.method === "initialize")
      return reply({
        protocolVersion: input.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fake-jira", version: "1" },
      });
    if (input.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (input.method === "tools/list") {
      return reply({
        tools: [
          "getJiraIssue",
          "searchJiraIssuesUsingJql",
          "updateJiraIssue",
        ].map((name) => ({ name, inputSchema: { type: "object" } })),
      });
    }
    assert.equal(input.method, "tools/call");
    assert.equal(input.params.name, "getJiraIssue");
    if (++requests === 1) return new Response("retry", { status: 429 });
    return reply({ content: [{ type: "text", text: JSON.stringify(issue) }] });
  };
  const { signal } = new AbortController();
  const result = await withJiraSource(
    config,
    vault,
    signal,
    async (connector) =>
      connector.normalize(await connector.fetch("PILOT-7", signal)),
    fetch,
  );
  assert.equal(result.externalKey, "PILOT-7");
  assert.deepEqual(methods, [
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/call",
    "tools/call",
  ]);
  expire = true;
  await assert.rejects(
    withJiraSource(
      config,
      vault,
      signal,
      async () => assert.fail("unexpected connection"),
      fetch,
    ),
    (error) =>
      error instanceof SourceConnectorError && error.code === "unauthorized",
  );
});

test("Jira issue security survives normalization and scoped comments are excluded", async () => {
  const connector = createJiraSourceConnector(
    { ...config, permissionScope: [] },
    async () => ({
      ...issue,
      fields: {
        ...issue.fields,
        security: { id: "40" },
        comment: {
          comments: [
            { body: "public observation" },
            {
              body: "restricted observation",
              visibility: { type: "role", value: "Administrators" },
            },
          ],
        },
      },
    }),
  );
  const source = connector.normalize(
    await connector.fetch(issue.key, new AbortController().signal),
  );
  assert.match(source.permissionScope[0], /^jira-security-[a-f0-9]{64}$/);
  assert.match(source.text, /public observation/);
  assert.doesNotMatch(source.text, /restricted observation/);
});

test("Jira refresh distinguishes issue denial from MCP failure and fences concurrent results", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sdd-jira-refresh-"));
  const database = join(directory, "workspace.sqlite");
  const db = openDb(database);
  const secondDb = openDb(database);
  t.after(() => {
    secondDb.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const keyPath = join(directory, "vault.key");
  createCredentialVault(db, { keyPath }).upsert({
    id: config.credentialRef,
    label: "Jira service credential",
    secret: "fake-atlassian-access-token",
  });
  const credentials = createLocalHumanCredentials(db);
  function sessionFor(projectId: string) {
    let token = "";
    credentials.provisionOwner(projectId, (issued) => {
      token = issued;
    });
    return { projectId, token };
  }
  const session = sessionFor("pilot");
  const other = sessionFor("other");
  const sources = createSourceImports(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const retrieve = createKnowledgeRetrieval(db);
  let toolResponse: () =>
    Response | object | Promise<Response | object> = () => ({
    structuredContent: issue,
  });
  const fetch = async (_url: string | URL, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    if (request.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    let result;
    if (request.method === "initialize") {
      result = {
        protocolVersion: request.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fake-jira", version: "1" },
      };
    } else if (request.method === "tools/list") {
      result = {
        tools: ["getJiraIssue", "searchJiraIssuesUsingJql"].map((name) => ({
          name,
          inputSchema: { type: "object" },
        })),
      };
    } else {
      assert.equal(request.params.name, "getJiraIssue");
      result = await toolResponse();
    }
    if (result instanceof Response) return result;
    return Response.json({ jsonrpc: "2.0", id: request.id, result });
  };
  const publicConfig = { ...config, permissionScope: [] };
  const sync = (connection = db, projectSession = session) =>
    syncJiraIssue(connection, projectSession, publicConfig, issue.key, {
      fetch,
      keyPath,
    });
  const first = await sync();
  await sync(db, other);
  const ref = first.snapshot.ref;
  const assertError =
    (code: SourceConnectorError["code"]) => (error: unknown) =>
      error instanceof SourceConnectorError && error.code === code;

  toolResponse = () => new Response("MCP session expired", { status: 404 });
  await assert.rejects(sync(), assertError("unavailable"));
  assert.equal(
    sources.inspect("pilot", ref)?.lastRefresh?.outcome,
    "unavailable",
  );
  assert.equal(provenance.isCurrentVisible("pilot", ref), true);

  let markRequested!: () => void;
  const pendingRequest = new Promise<void>((resolve) => {
    markRequested = resolve;
  });
  let finishResponse!: (result: object) => void;
  const delayedResponse = new Promise<object>((resolve) => {
    finishResponse = resolve;
  });
  toolResponse = () => {
    markRequested();
    return delayedResponse;
  };
  const delayed = sync();
  const superseded = assert.rejects(delayed, assertError("superseded"));
  await Promise.race([pendingRequest, delayed]);
  toolResponse = () => ({ isError: true, structuredContent: { status: 404 } });
  await assert.rejects(sync(secondDb), assertError("restricted"));
  finishResponse({ structuredContent: issue });
  await superseded;
  assert.equal(sources.inspect("pilot", ref), undefined);
  assert.equal(provenance.isCurrentVisible("pilot", ref), false);
  assert.equal(provenance.isPublicHistory("pilot", ref), false);
  assert.deepEqual(provenance.getSnapshot("pilot", ref), first.snapshot);
  assert.equal(
    retrieve("pilot", { query: "reconciliation" }).matches.length,
    0,
  );
  assert.equal(
    retrieve("other", { query: "reconciliation" }).matches.length,
    1,
  );

  toolResponse = () => new Response("MCP credential expired", { status: 401 });
  await assert.rejects(sync(), assertError("unauthorized"));
  assert.equal(sources.inspect("pilot", ref), undefined);
  toolResponse = () => ({
    structuredContent: {
      ...issue,
      fields: { ...issue.fields, updated: "2026-12-14T01:00:00Z" },
    },
  });
  await assert.rejects(sync(), assertError("invalid_response"));
  assert.equal(sources.inspect("pilot", ref), undefined);
  toolResponse = () => ({ structuredContent: issue });
  assert.deepEqual(await sync(), { ...first, changed: false });
  assert.equal(
    sources.inspect("pilot", ref)?.lastRefresh?.outcome,
    "available",
  );
  assert.equal(provenance.isCurrentVisible("pilot", ref), true);
  let developer = "";
  credentials.provisionMember(session, "developer", "developer", (token) => {
    developer = token;
  });
  assert.throws(
    () =>
      restrictJiraIssue(
        db,
        { ...session, token: developer },
        publicConfig,
        issue.key,
      ),
    /administrator session/,
  );
  initProject(directory, { id: "pilot", name: "Pilot" }, () => {});
  const input = join(directory, "jira.json");
  const credentialFile = join(directory, "session.json");
  writeFileSync(input, JSON.stringify(publicConfig));
  writeFileSync(credentialFile, JSON.stringify(session), { mode: 0o600 });
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../cli.mjs", import.meta.url)),
      "jira-restrict",
      "--input",
      input,
      "--issue",
      issue.key,
      "--credential-file",
      credentialFile,
      "--json",
    ],
    {
      cwd: directory,
      env: { ...process.env, VIBE_KANBAN_DB: database },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    sourceId: ref.id,
    availability: "restricted",
  });
  assert.equal(sources.inspect("pilot", ref), undefined);
  assert.ok(
    db
      .prepare(
        "SELECT 1 FROM gateway_audit_events WHERE action = 'sdd.source.restricted'",
      )
      .get(),
  );
  assert.equal(provenance.isCurrentVisible("other", ref), true);
});
