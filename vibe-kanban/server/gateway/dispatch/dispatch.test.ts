import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-expect-error production domain is JavaScript without declarations
import { approve, createTicket, loadWorkflow, openDb, ticketWithGuidance } from "../../../cli/domain.mjs";
import { createGatewayPersistence } from "../persistence/service.ts";
import { createDispatchService } from "./service.ts";

function setup(options: { launchError?: string } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "vk-dispatch-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const persistence = createGatewayPersistence(db);
  const task = createTicket(db, { title: "Approved dispatch", type: "task", kind: "feature", specification: "Implement safely", execution_plan: "- [ ] Build\n- [ ] Verify", actor: "agent" });
  approve(db, task.id, "user");
  const launches: string[] = [];
  const runtimes = {
    list: () => [{ id: "codex", available: true }],
    async launch(input: any) { launches.push(input.sessionId); if (options.launchError) throw new Error(options.launchError); persistence.transitionSession(input.sessionId, "starting", { resumeId: input.resumeId }); persistence.transitionSession(input.sessionId, "running"); return persistence.session(input.sessionId); },
    input: () => ({ delivered: true }),
  };
  const deps = {
    ticketWithGuidance,
    listInstructions: () => ({ instructions: [{ name: "agents", path: "AGENTS.md", content: "Follow workflow gates" }] }),
    loadWorkflow,
    getSkill: (name: string) => ({ name, description: name, workflow: null, documents: [{ path: "SKILL.md", content: name }] }),
  };
  const service = createDispatchService({ db, deps, persistence, runtimes, routing: { preview: () => ({ mode: "automatic", policyId: "auto", selected: { runtimeId: "codex" }, candidates: [], reason: "selected" }) }, registry: { resolve: () => { throw new Error("not used"); } }, maxConcurrency: 2 });
  const close = () => { db.close(); if (previous === undefined) delete process.env.VIBE_KANBAN_DB; else process.env.VIBE_KANBAN_DB = previous; rmSync(directory, { recursive: true, force: true }); };
  return { db, persistence, service, taskId: task.id, launches, close };
}

test("dispatch rejects unapproved tickets and builds bounded approved context", () => {
  const { db, service, taskId, close } = setup();
  try {
    db.prepare("UPDATE tickets SET user_reviewed=0,approved_revision_id=NULL WHERE id=?").run(taskId);
    assert.throws(() => service.contextBuilder.build(taskId), /not approved/);
    approve(db, taskId, "user");
    const context = service.contextBuilder.build(taskId, ["vibe-kanban"]);
    assert.equal(context.ticket.id, taskId);
    assert.match(context.instructions[0].content, /workflow gates/);
    assert.equal(context.skills[0].name, "vibe-kanban");
  } finally { close(); }
});

test("dispatch is idempotent, bounded, attributable, and preserves ticket gates", async () => {
  const { db, persistence, service, taskId, launches, close } = setup();
  try {
    const before = ticketWithGuidance(db, taskId);
    const request = { idempotencyKey: "dispatch-once", runtimeId: "codex", prompt: "Implement", workspace: { root: process.cwd(), permissionMode: "full-workspace", networkMode: "enabled", approvalMode: "on-request" }, specialists: [{ key: "review" }] };
    const first = await service.dispatch(taskId, request);
    const second = await service.dispatch(taskId, request);
    assert.equal(second.idempotent, true);
    assert.equal(first.executions.length, 3);
    assert.equal(launches.length, 2);
    assert.deepEqual(first.executions.map((item: any) => item.role), ["primary", "specialist", "aggregation"]);
    const active = first.executions.filter((item: any) => item.state === "running");
    for (const lease of active) { const session = persistence.repository.sessionForRun(lease.runId); assert.ok(session); persistence.transitionSession(session.id, "completed"); }
    await service.pump();
    assert.equal(launches.length, 3);
    const after = ticketWithGuidance(db, taskId);
    assert.equal(after.user_reviewed, before.user_reviewed);
    assert.equal(after.approved_revision_id, before.approved_revision_id);
    assert.equal(after.local_review, before.local_review);
    assert.equal(after.commits.length, 0);
    assert.ok(after.events.some((event: any) => event.type === "gateway.dispatch_queued"));
  } finally { close(); }
});

test("interrupted executions become resumable without creating a duplicate run", async () => {
  const { persistence, service, taskId, launches, close } = setup();
  try {
    const result = await service.dispatch(taskId, { idempotencyKey: "resume-once", runtimeId: "codex", workspace: { root: process.cwd() } });
    const lease = result.primary;
    assert.ok(lease);
    const session = persistence.repository.sessionForRun(lease.runId);
    assert.ok(session);
    persistence.transitionSession(session.id, "interrupted");
    const reconciled = service.executions(taskId).find((item: any) => item.id === lease.id);
    assert.equal(reconciled.state, "expired");
    await service.resume(lease.id);
    assert.equal(launches.length, 2);
    assert.equal(service.repository.get(lease.id)?.state, "running");
    assert.equal(persistence.repository.sessionForRun(lease.runId)?.status, "running");
  } finally { close(); }
});

test("launch failures terminalize runs so retry remains available", async () => {
  const { persistence, service, taskId, close } = setup({ launchError: "runtime unavailable" });
  try {
    const result = await service.dispatch(taskId, { idempotencyKey: "launch-failure", runtimeId: "codex", workspace: { root: process.cwd() } });
    assert.equal(result.primary?.state, "failed");
    assert.equal(persistence.run(result.primary.runId).status, "failed");
    const retry = await service.retry(result.primary.id, "launch-failure-retry");
    assert.equal(retry?.state, "failed");
  } finally { close(); }
});

test("workflow state and running lease timeouts are enforced", async () => {
  const { db, service, taskId, close } = setup();
  try {
    db.prepare("UPDATE tickets SET status='in_review' WHERE id=?").run(taskId);
    assert.throws(() => service.contextBuilder.build(taskId), /cannot be dispatched/);
    db.prepare("UPDATE tickets SET status='open' WHERE id=?").run(taskId);
    const result = await service.dispatch(taskId, { idempotencyKey: "timeout", runtimeId: "codex", workspace: { root: process.cwd() } });
    assert.ok(result.primary);
    db.prepare("UPDATE gateway_execution_leases SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(result.primary.id);
    await service.pump();
    assert.equal(service.repository.get(result.primary.id)?.state, "cancelled");
  } finally { close(); }
});

test("failed graph creation rolls back earlier executions and heartbeat preserves active runs", async () => {
  const { db, service, taskId, close } = setup();
  try {
    await assert.rejects(() => service.dispatch(taskId, { idempotencyKey: "partial", runtimeId: "codex", workspace: { root: process.cwd() }, specialists: [{ key: "bad", routeId: "missing" }] }), /not used/);
    assert.equal(service.repository.forTicket(taskId).length, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM gateway_runs WHERE ticket_id=?").get(taskId).count, 0);
    const result = await service.dispatch(taskId, { idempotencyKey: "heartbeat", runtimeId: "codex", workspace: { root: process.cwd() } });
    assert.ok(result.primary);
    db.prepare("UPDATE gateway_execution_leases SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(result.primary.id);
    service.heartbeatRun(result.primary.runId);
    await service.pump();
    assert.equal(service.repository.get(result.primary.id)?.state, "running");
  } finally { close(); }
});
