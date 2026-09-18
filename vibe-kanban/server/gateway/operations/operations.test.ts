import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-expect-error production domain is JavaScript without declarations
import { openDb } from "../../../cli/domain.mjs";
import { createGatewayPersistence } from "../persistence/service.ts";
import { createOperationsService } from "./service.ts";

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "vk-operations-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  let service: any;
  const persistence = createGatewayPersistence(
    db,
    () => undefined,
    (run, usage) => service?.enforceUsage(run, usage),
  );
  const registry = {
    list: () => ({
      providers: [{ id: "p", name: "Provider", health: { status: "healthy" } }],
      models: [],
      routes: [],
    }),
  };
  service = createOperationsService(db, persistence, registry);
  const close = () => {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  };
  return { db, persistence, service, close };
}

test("operations aggregate usage, routes, errors, active sessions, and redacted audit", () => {
  const { db, persistence, service, close } = setup();
  try {
    const conversation = persistence.createConversation({ title: "Ops" });
    const workspace = persistence.selectWorkspace({ root: process.cwd() });
    const run = persistence.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    const session = persistence.startSession({
      runId: run.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
    persistence.transitionSession(session.id, "starting");
    persistence.transitionSession(session.id, "running");
    persistence.saveUsage(run.id, {
      inputTokens: 10,
      outputTokens: 5,
      estimatedCostUsd: 0.02,
      latencyMs: 20,
    });
    persistence.appendEvent(run.id, "route.selected", { reason: "manual" });
    persistence.appendEvent(run.id, "run.error", { message: "temporary" });
    service.saveLimit({
      scopeType: "global",
      budgetUsd: 1,
      maxConcurrency: 5,
      detail: "sk-1234567890abcdef",
    });
    const summary = service.summary();
    assert.equal(summary.totals.totalTokens, 15);
    assert.equal(summary.active.length, 1);
    assert.equal(summary.routes.length, 1);
    assert.equal(summary.errors.length, 1);
    assert.equal(summary.limits.length, 1);
    assert.doesNotMatch(JSON.stringify(summary.audit), /sk-123/);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM gateway_audit_events").get()
        .count,
      1,
    );
  } finally {
    close();
  }
});

test("effective runtime settings use the strictest matching scope", () => {
  const { service, close } = setup();
  try {
    service.saveLimit({ scopeType: "global", timeoutMs: 30000, maxRetries: 4 });
    service.saveLimit({
      scopeType: "runtime",
      scopeId: "codex",
      timeoutMs: 10000,
      maxRetries: 2,
    });
    assert.deepEqual(service.settings({ runtimeId: "codex" }), {
      budgetUsd: null,
      maxConcurrency: null,
      timeoutMs: 10000,
      maxRetries: 2,
      retentionDays: null,
    });
  } finally {
    close();
  }
});

test("limits exclude the current run, reject another active run, and preserve active retention", () => {
  const { db, persistence, service, close } = setup();
  try {
    service.saveLimit({ scopeType: "global", maxConcurrency: 1 });
    const conversation = persistence.createConversation({ title: "Active" });
    const run = persistence.startRun({
      conversationId: conversation.id,
      kind: "proxy",
      runtimeId: "codex",
    });
    persistence.transitionRun(run.id, "routing");
    persistence.transitionRun(run.id, "connecting");
    assert.doesNotThrow(() =>
      service.assertAllowed({ runtimeId: "codex", runId: run.id }),
    );
    assert.throws(
      () => service.assertAllowed({ runtimeId: "codex" }),
      /concurrency limit/,
    );
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM gateway_audit_events WHERE action='limit.rejected'",
        )
        .get().count,
      1,
    );
    db.prepare(
      "UPDATE gateway_runs SET created_at='2000-01-01T00:00:00.000Z'",
    ).run();
    assert.equal(service.applyRetention(30).deletedConversations, 0);
    persistence.cancelRun(run.id);
    assert.equal(service.applyRetention(30).deletedConversations, 1);
  } finally {
    close();
  }
});

test("incremental provider and policy budgets cancel the run with durable evidence", () => {
  const { db, persistence, service, close } = setup();
  try {
    const at = new Date().toISOString();
    db.prepare(
      "INSERT INTO gateway_providers(id,name,protocol,base_url,timeout_ms,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      "p",
      "Provider",
      "openai-compatible",
      "https://example.test/v1",
      1000,
      1,
      at,
      at,
    );
    db.prepare(
      "INSERT INTO gateway_models(id,provider_id,upstream_id,display_name,capabilities,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run("m", "p", "m", "Model", "{}", 1, at, at);
    service.saveLimit({ scopeType: "provider", scopeId: "p", budgetUsd: 0.01 });
    service.saveLimit({
      scopeType: "policy",
      scopeId: "cost-safe",
      budgetUsd: 0.01,
    });
    const conversation = persistence.createConversation({ title: "Budget" });
    const run = persistence.startRun({
      conversationId: conversation.id,
      kind: "proxy",
      providerId: "p",
      modelId: "m",
    });
    persistence.appendEvent(run.id, "route.selected", {
      policyId: "cost-safe",
    });
    persistence.transitionRun(run.id, "routing");
    persistence.saveUsage(run.id, {
      inputTokens: 100,
      outputTokens: 50,
      estimatedCostUsd: 0.02,
    });
    assert.equal(persistence.run(run.id).status, "cancelled");
    assert.equal(
      persistence
        .events(run.id)
        .filter((event: any) => event.type === "limit.exceeded").length,
      2,
    );
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM gateway_audit_events WHERE action='limit.exceeded'",
        )
        .get().count,
      2,
    );
  } finally {
    close();
  }
});

test("retention excludes orphaned sessions that can still be resumed", () => {
  const { db, persistence, service, close } = setup();
  try {
    const conversation = persistence.createConversation({
      title: "Recoverable",
    });
    const workspace = persistence.selectWorkspace({ root: process.cwd() });
    const run = persistence.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    const session = persistence.startSession({
      runId: run.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
    persistence.transitionSession(session.id, "starting");
    persistence.transitionSession(session.id, "orphaned");
    db.prepare(
      "UPDATE gateway_runs SET created_at='2000-01-01T00:00:00.000Z'",
    ).run();
    assert.equal(service.retentionPreview(30).count, 0);
    assert.equal(service.applyRetention(30).deletedConversations, 0);
    assert.ok(persistence.conversation(conversation.id));
  } finally {
    close();
  }
});
