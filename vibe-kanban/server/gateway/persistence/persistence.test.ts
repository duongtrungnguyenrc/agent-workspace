import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// The production domain is JavaScript and intentionally has no declaration surface.
// @ts-expect-error imported for migration integration coverage
import { createTicket, openDb } from "../../../cli/domain.mjs";
import { createGatewayPersistence } from "./service.ts";

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "vk-persistence-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const emitted: any[] = [];
  const service = createGatewayPersistence(db, (event) => emitted.push(event));
  const close = () => {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  };
  return { db, service, emitted, close };
}

test("messages and events remain ordered, redacted, bounded, and reconnectable", () => {
  const { db, service, emitted, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Agent chat" });
    service.repository.appendMessage({ conversationId: conversation.id, role: "user", content: "Use sk-1234567890abcdef" });
    service.repository.appendMessage({ conversationId: conversation.id, role: "assistant", content: "Ready" });
    const run = service.startRun({ conversationId: conversation.id, kind: "proxy", idempotencyKey: "once" });
    assert.equal(service.startRun({ conversationId: conversation.id, kind: "proxy", idempotencyKey: "once" }).id, run.id);
    for (let index = 0; index < 8; index += 1) service.repository.appendEvent(run.id, "output.delta", { delta: `part-${index}` }, 5);
    const history = service.history(conversation.id, 0);
    assert.deepEqual(history.messages.map((message: any) => message.sequence), [1, 2]);
    assert.match(history.messages[0].content, /\[REDACTED\]/);
    assert.deepEqual(service.events(run.id).map((event: any) => event.sequence), [5, 6, 7, 8, 9]);
    assert.equal(emitted[0].sequence, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM gateway_runs").get().count, 1);
  } finally { close(); }
});

test("agent input reaches the attached runtime once and sensitive replies are not persisted", async () => {
  const { db, service, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Runtime" });
    const workspace = service.selectWorkspace({ root: process.cwd(), permissionMode: "full-workspace", networkMode: "enabled", approvalMode: "never" });
    const run = service.startRun({ conversationId: conversation.id, kind: "agent", runtimeId: "codex" });
    const session = service.startSession({ runId: run.id, runtimeId: "codex", workspaceId: workspace.id });
    service.transitionSession(session.id, "starting");
    service.transitionSession(session.id, "running", { processId: 123 });
    const delivered: string[] = [];
    service.attachRuntime(session.id, { input: (response) => { delivered.push(response); } });
    service.requestInput(session.id, { requestId: "approval-1", prompt: "Enter token", sensitive: true });
    await service.answerInput(session.id, "approval-1", "sk-sensitive-user-reply");
    assert.deepEqual(delivered, ["sk-sensitive-user-reply"]);
    assert.equal(service.session(session.id).status, "running");
    const stored = db.prepare("SELECT status,response FROM gateway_inputs WHERE request_id='approval-1'").get() as { status: string; response: string };
    assert.equal(stored.status, "delivered");
    assert.equal(stored.response, "[REDACTED]");
  } finally { close(); }
});

test("sensitive replies fail closed when no runtime is connected", async () => {
  const { db, service, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Sensitive input" });
    const workspace = service.selectWorkspace({ root: process.cwd() });
    const run = service.startRun({ conversationId: conversation.id, kind: "agent", runtimeId: "codex" });
    const session = service.startSession({ runId: run.id, runtimeId: "codex", workspaceId: workspace.id });
    service.transitionSession(session.id, "starting");
    service.transitionSession(session.id, "running");
    service.requestInput(session.id, { requestId: "secret", prompt: "Secret", sensitive: true });
    await assert.rejects(() => service.answerInput(session.id, "secret", "private"), /connected runtime/);
    const stored = db.prepare("SELECT status,response FROM gateway_inputs WHERE request_id='secret'").get() as { status: string; response: string | null };
    assert.equal(stored.status, "pending");
    assert.equal(stored.response, null);
  } finally { close(); }
});

test("input requests are idempotent and persisted replies can retry runtime delivery", async () => {
  const { service, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Retry input" });
    const workspace = service.selectWorkspace({ root: process.cwd() });
    const run = service.startRun({ conversationId: conversation.id, kind: "agent", runtimeId: "codex" });
    const session = service.startSession({ runId: run.id, runtimeId: "codex", workspaceId: workspace.id });
    service.transitionSession(session.id, "starting");
    service.transitionSession(session.id, "running");
    service.requestInput(session.id, { requestId: "question", prompt: "Continue?" });
    service.requestInput(session.id, { requestId: "question", prompt: "Continue?" });
    assert.equal(service.events(run.id).filter((event: any) => event.type === "input.requested").length, 1);

    const detachFailingRuntime = service.attachRuntime(session.id, { input: () => { throw new Error("runtime busy"); } });
    await assert.rejects(() => service.answerInput(session.id, "question", "yes"), /runtime busy/);
    detachFailingRuntime();
    const delivered: string[] = [];
    service.attachRuntime(session.id, { input: (response) => { delivered.push(response); } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(delivered, ["yes"]);
    assert.equal(service.repository.inputRequest(session.id, "question").status, "delivered");
    assert.equal(service.session(session.id).status, "running");
  } finally { close(); }
});

test("run context and workspace modes are validated before persistence", () => {
  const { service, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Validation" });
    assert.throws(
      () => service.startRun({ conversationId: conversation.id, kind: "proxy", contextSnapshot: { source: "x".repeat(65_536) } }),
      /context snapshot must not exceed 64 KiB/,
    );
    assert.throws(
      () => service.selectWorkspace({ root: process.cwd(), permissionMode: "root" }),
      /invalid workspace permission mode/,
    );
  } finally { close(); }
});

test("run transitions, cancellation, retry, usage, tools, and ticket references are idempotent", () => {
  const { db, service, close } = setup();
  try {
    const ticket = createTicket(db, { title: "Linked gateway work", type: "task" });
    const conversation = service.createConversation({ title: "Proxy", ticketId: ticket.id });
    const run = service.startRun({ conversationId: conversation.id, ticketId: ticket.id, kind: "proxy" });
    for (const status of ["routing", "connecting", "streaming", "completed"]) service.transitionRun(run.id, status);
    service.saveUsage(run.id, { inputTokens: 10, cachedInputTokens: 2, outputTokens: 5, estimatedCostUsd: 0.01, final: true });
    service.saveTool({ id: "tool-1", runId: run.id, name: "shell", status: "completed", summary: "ran command" });
    const retry = service.retryRun(run.id, { idempotencyKey: "retry-once" });
    assert.equal(retry.retryOf, run.id);
    assert.equal(service.cancelRun(retry.id)!.status, "cancelled");
    assert.equal(service.cancelRun(retry.id)!.status, "cancelled");
    const history = service.history(conversation.id);
    assert.equal(history.runs[0].usage.totalTokens, 15);
    assert.equal(history.runs[0].tools[0].name, "shell");
    const linked = db.prepare("SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id=? AND type='gateway.run_linked'").get(ticket.id) as { count: number };
    assert.equal(linked.count, 2);
  } finally { close(); }
});

test("restart recovery distinguishes resumable interrupted sessions from orphaned sessions", () => {
  const { service, emitted, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Recovery" });
    const workspace = service.selectWorkspace({ root: process.cwd() });
    const makeSession = (resumeId?: string) => {
      const run = service.startRun({ conversationId: conversation.id, kind: "agent", runtimeId: "codex" });
      const session = service.startSession({ runId: run.id, runtimeId: "codex", workspaceId: workspace.id, resumeId });
      service.transitionSession(session.id, "starting");
      service.transitionSession(session.id, "running");
      return session;
    };
    const resumable = makeSession("resume-1");
    const orphan = makeSession();
    service.repository.transitionSession(resumable.id, "running", { processId: 123 });
    const updatedWorkspace = service.selectWorkspace({ id: workspace.id, root: process.cwd(), approvalMode: "never" });
    assert.equal(updatedWorkspace.approvalMode, "never");
    const recovered = service.recover();
    assert.equal(recovered.length, 2);
    assert.equal(service.session(resumable.id).status, "interrupted");
    assert.equal(service.session(resumable.id).processId, null);
    assert.equal(service.session(orphan.id).status, "orphaned");
    assert.ok(emitted.some((event) => event.payload?.reason === "server_restart"));
  } finally { close(); }
});
