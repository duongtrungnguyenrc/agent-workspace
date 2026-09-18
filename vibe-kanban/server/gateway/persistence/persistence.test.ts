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
    service.repository.appendMessage({
      conversationId: conversation.id,
      role: "user",
      content: "Use sk-1234567890abcdef",
    });
    service.repository.appendMessage({
      conversationId: conversation.id,
      role: "assistant",
      content: "Ready",
    });
    const run = service.startRun({
      conversationId: conversation.id,
      kind: "proxy",
      idempotencyKey: "once",
    });
    assert.equal(
      service.startRun({
        conversationId: conversation.id,
        kind: "proxy",
        idempotencyKey: "once",
      }).id,
      run.id,
    );
    for (let index = 0; index < 8; index += 1)
      service.repository.appendEvent(
        run.id,
        "output.delta",
        { delta: `part-${index}` },
        5,
      );
    const history = service.history(conversation.id, 0);
    assert.deepEqual(
      history.messages.map((message: any) => message.sequence),
      [1, 2],
    );
    assert.match(history.messages[0].content, /\[REDACTED\]/);
    assert.deepEqual(
      service.events(run.id).map((event: any) => event.sequence),
      [5, 6, 7, 8, 9],
    );
    assert.equal(emitted[0].sequence, 1);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM gateway_runs").get().count,
      1,
    );
  } finally {
    close();
  }
});

test("a blocked agent is visible from outside its own conversation, with the ticket it belongs to", async () => {
  const { db, service, close } = setup();
  try {
    const ticket = createTicket(db, { title: "Export", type: "task" });
    const first = service.createConversation({
      title: "Plan the export",
      ticketId: ticket.id,
    });
    const second = service.createConversation({ title: "Side quest" });
    const workspace = service.selectWorkspace({
      root: process.cwd(),
      permissionMode: "read-only",
      networkMode: "restricted",
      approvalMode: "on-request",
    });
    const sessions = [first, second].map((conversation) => {
      const run = service.startRun({
        conversationId: conversation.id,
        kind: "agent",
        runtimeId: "codex",
      });
      const session = service.startSession({
        runId: run.id,
        runtimeId: "codex",
        workspaceId: workspace.id,
      });
      service.transitionSession(session.id, "starting");
      service.transitionSession(session.id, "running");
      return session;
    });
    service.requestInput(sessions[0].id, {
      requestId: "approve-1",
      kind: "approval",
      prompt: "Run the migration?",
    });
    service.requestInput(sessions[1].id, {
      requestId: "ask-1",
      kind: "text",
      prompt: "Which branch?",
    });

    const waiting = service.waitingInputs();
    assert.deepEqual(
      waiting.map((item: any) => [
        item.conversationTitle,
        item.kind,
        item.ticketId,
      ]),
      [
        ["Plan the export", "approval", ticket.id],
        ["Side quest", "text", null],
      ],
    );
    assert.ok(
      waiting.every(
        (item: any) => item.conversationId && item.runId && item.sessionId,
      ),
    );

    // Answering removes it from the queue: the badge has to go down as well as up.
    await service.answerInput(sessions[0].id, "approve-1", "allow");
    assert.deepEqual(
      service.waitingInputs().map((item: any) => item.requestId),
      ["ask-1"],
    );
    service.cancelPendingInputs(sessions[1].id);
    assert.deepEqual(service.waitingInputs(), []);
  } finally {
    close();
  }
});

test("agent input reaches the attached runtime once and sensitive replies are not persisted", async () => {
  const { db, service, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Runtime" });
    const workspace = service.selectWorkspace({
      root: process.cwd(),
      permissionMode: "full-workspace",
      networkMode: "enabled",
      approvalMode: "never",
    });
    const run = service.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    const session = service.startSession({
      runId: run.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
    service.transitionSession(session.id, "starting");
    service.transitionSession(session.id, "running", { processId: 123 });
    const delivered: string[] = [];
    service.attachRuntime(session.id, {
      input: (response) => {
        delivered.push(String(response));
      },
    });
    service.requestInput(session.id, {
      requestId: "approval-1",
      prompt: "Enter token",
      sensitive: true,
    });
    await service.answerInput(
      session.id,
      "approval-1",
      "sk-sensitive-user-reply",
    );
    assert.deepEqual(delivered, ["sk-sensitive-user-reply"]);
    assert.equal(service.session(session.id).status, "running");
    const stored = db
      .prepare(
        "SELECT status,response FROM gateway_inputs WHERE request_id='approval-1'",
      )
      .get() as { status: string; response: string };
    assert.equal(stored.status, "delivered");
    assert.equal(stored.response, "[REDACTED]");
  } finally {
    close();
  }
});

test("structured approval and question replies round-trip through durable input storage", async () => {
  const { service, close } = setup();
  try {
    const conversation = service.createConversation({
      title: "Structured input",
    });
    const workspace = service.selectWorkspace({ root: process.cwd() });
    const run = service.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    const session = service.startSession({
      runId: run.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
    service.transitionSession(session.id, "starting");
    service.transitionSession(session.id, "running");
    const delivered: unknown[] = [];
    service.attachRuntime(session.id, {
      input: (response) => {
        delivered.push(response);
      },
    });
    service.requestInput(session.id, {
      requestId: "approve-1",
      kind: "approval",
      prompt: "Run command?",
      metadata: { options: ["allow", "deny"] },
    });
    assert.deepEqual(service.pendingInputs(session.id)[0].metadata.options, [
      "allow",
      "deny",
    ]);
    await service.answerInput(session.id, "approve-1", { decision: "allow" });
    assert.deepEqual(delivered, [{ decision: "allow" }]);
    assert.deepEqual(
      service.repository.inputRequest(session.id, "approve-1").response,
      { decision: "allow" },
    );
  } finally {
    close();
  }
});

test("cancelling durable inputs restores a waiting session after the last request", () => {
  const { service, close } = setup();
  try {
    const conversation = service.createConversation({
      title: "Cancelled input",
    });
    const workspace = service.selectWorkspace({ root: process.cwd() });
    const run = service.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "claude-code",
    });
    const session = service.startSession({
      runId: run.id,
      runtimeId: "claude-code",
      workspaceId: workspace.id,
    });
    service.transitionSession(session.id, "starting");
    service.transitionSession(session.id, "running");
    service.requestInput(session.id, {
      requestId: "first",
      kind: "approval",
      prompt: "First?",
    });
    service.requestInput(session.id, {
      requestId: "second",
      kind: "questions",
      prompt: "Second?",
    });

    assert.equal(service.cancelInput(session.id, "first", "sdk_abort"), true);
    assert.equal(service.session(session.id).status, "waiting_for_input");
    assert.equal(service.cancelInput(session.id, "second", "sdk_abort"), true);
    assert.equal(service.session(session.id).status, "running");
    assert.deepEqual(service.pendingInputs(session.id), []);
    assert.equal(
      service
        .events(run.id)
        .filter((event: any) => event.type === "input.cancelled").length,
      2,
    );
  } finally {
    close();
  }
});

test("sensitive replies fail closed when no runtime is connected", async () => {
  const { db, service, close } = setup();
  try {
    const conversation = service.createConversation({
      title: "Sensitive input",
    });
    const workspace = service.selectWorkspace({ root: process.cwd() });
    const run = service.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    const session = service.startSession({
      runId: run.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
    service.transitionSession(session.id, "starting");
    service.transitionSession(session.id, "running");
    service.requestInput(session.id, {
      requestId: "secret",
      prompt: "Secret",
      sensitive: true,
    });
    await assert.rejects(
      () => service.answerInput(session.id, "secret", "private"),
      /connected runtime/,
    );
    const stored = db
      .prepare(
        "SELECT status,response FROM gateway_inputs WHERE request_id='secret'",
      )
      .get() as { status: string; response: string | null };
    assert.equal(stored.status, "pending");
    assert.equal(stored.response, null);
  } finally {
    close();
  }
});

test("input requests are idempotent and persisted replies can retry runtime delivery", async () => {
  const { service, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Retry input" });
    const workspace = service.selectWorkspace({ root: process.cwd() });
    const run = service.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    const session = service.startSession({
      runId: run.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
    service.transitionSession(session.id, "starting");
    service.transitionSession(session.id, "running");
    service.requestInput(session.id, {
      requestId: "question",
      prompt: "Continue?",
    });
    service.requestInput(session.id, {
      requestId: "question",
      prompt: "Continue?",
    });
    assert.equal(
      service
        .events(run.id)
        .filter((event: any) => event.type === "input.requested").length,
      1,
    );

    const detachFailingRuntime = service.attachRuntime(session.id, {
      input: () => {
        throw new Error("runtime busy");
      },
    });
    await assert.rejects(
      () => service.answerInput(session.id, "question", "yes"),
      /runtime busy/,
    );
    detachFailingRuntime();
    const delivered: string[] = [];
    service.attachRuntime(session.id, {
      input: (response) => {
        delivered.push(String(response));
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(delivered, ["yes"]);
    assert.equal(
      service.repository.inputRequest(session.id, "question").status,
      "delivered",
    );
    assert.equal(service.session(session.id).status, "running");
  } finally {
    close();
  }
});

test("run context and workspace modes are validated before persistence", () => {
  const { service, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Validation" });
    assert.throws(
      () =>
        service.startRun({
          conversationId: conversation.id,
          kind: "proxy",
          contextSnapshot: { source: "x".repeat(65_536) },
        }),
      /context snapshot must not exceed 64 KiB/,
    );
    assert.throws(
      () =>
        service.selectWorkspace({
          root: process.cwd(),
          permissionMode: "root",
        }),
      /invalid workspace permission mode/,
    );
  } finally {
    close();
  }
});

test("run transitions, cancellation, retry, usage, tools, and ticket references are idempotent", () => {
  const { db, service, close } = setup();
  try {
    const ticket = createTicket(db, {
      title: "Linked gateway work",
      type: "task",
    });
    const conversation = service.createConversation({
      title: "Proxy",
      ticketId: ticket.id,
    });
    const run = service.startRun({
      conversationId: conversation.id,
      ticketId: ticket.id,
      kind: "proxy",
    });
    for (const status of ["routing", "connecting", "streaming", "completed"])
      service.transitionRun(run.id, status);
    service.saveUsage(run.id, {
      inputTokens: 10,
      cachedInputTokens: 2,
      outputTokens: 5,
      estimatedCostUsd: 0.01,
      final: true,
    });
    service.saveTool({
      id: "tool-1",
      runId: run.id,
      name: "shell",
      status: "completed",
      summary: "ran command",
    });
    const retry = service.retryRun(run.id, { idempotencyKey: "retry-once" });
    assert.equal(retry.retryOf, run.id);
    assert.equal(service.cancelRun(retry.id)!.status, "cancelled");
    assert.equal(service.cancelRun(retry.id)!.status, "cancelled");
    const history = service.history(conversation.id);
    assert.equal(history.runs[0].usage.totalTokens, 15);
    assert.equal(history.runs[0].tools[0].name, "shell");
    const linked = db
      .prepare(
        "SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id=? AND type='gateway.run_linked'",
      )
      .get(ticket.id) as { count: number };
    assert.equal(linked.count, 2);
  } finally {
    close();
  }
});

test("a new run in the same conversation continues the agent thread the last one left behind", () => {
  const { service, close } = setup();
  try {
    const conversation = service.createConversation({
      title: "Keep the context",
    });
    const other = service.createConversation({ title: "Somewhere else" });
    const workspace = service.selectWorkspace({ root: process.cwd() });
    const session = (
      conversationId: string,
      runtimeId = "codex",
      extra: Record<string, unknown> = {},
    ) => {
      const run = service.startRun({
        conversationId,
        kind: "agent",
        runtimeId,
      });
      return service.startSession({
        runId: run.id,
        runtimeId,
        workspaceId: workspace.id,
        ...extra,
      });
    };

    const first = session(conversation.id);
    assert.equal(first.resumeId, null);
    service.transitionSession(first.id, "starting", { resumeId: "thread-1" });
    service.transitionSession(first.id, "running");
    service.transitionSession(first.id, "completed");

    // The next message continues the same thread rather than starting the agent over.
    assert.equal(session(conversation.id).resumeId, "thread-1");
    // A different runtime cannot use another runtime's thread, and another conversation is separate work.
    assert.equal(session(conversation.id, "claude-code").resumeId, null);
    assert.equal(session(other.id).resumeId, null);
    // A caller can still ask for a clean thread, or name its own.
    assert.equal(
      session(conversation.id, "codex", { fresh: true }).resumeId,
      null,
    );
    assert.equal(
      session(conversation.id, "codex", { resumeId: "thread-9" }).resumeId,
      "thread-9",
    );

    // A thread the runtime no longer has is forgotten, so the next run does not try it again.
    service.clearSessionResume(first.id);
    const stale = service.repository.lastSessionForConversation(
      conversation.id,
      "codex",
    );
    assert.notEqual(stale?.resumeId, "thread-1");
  } finally {
    close();
  }
});

test("the digest carries what was said when a thread cannot be resumed", () => {
  const { service, close } = setup();
  try {
    const conversation = service.createConversation({ title: "Digest" });
    const run = service.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    service.repository.appendMessage({
      conversationId: conversation.id,
      runId: run.id,
      role: "user",
      content: "add a csv export",
    });
    service.repository.appendMessage({
      conversationId: conversation.id,
      runId: run.id,
      role: "assistant",
      content: "I added the route\nand a test.",
    });
    const digest = service.conversationDigestForRun(run.id);
    assert.match(digest, /could not be resumed/);
    assert.match(digest, /User: add a csv export/);
    assert.match(digest, /You: I added the route and a test\./);
    assert.equal(service.conversationDigestForRun("missing-run"), "");
  } finally {
    close();
  }
});

test("restart recovery distinguishes resumable interrupted sessions from orphaned sessions", () => {
  const { service, emitted, close } = setup();
  try {
    const workspace = service.selectWorkspace({ root: process.cwd() });
    // Separate conversations, because a second session in the same one would inherit the first one's thread.
    const makeSession = (resumeId?: string) => {
      const conversation = service.createConversation({
        title: `Recovery ${resumeId || "fresh"}`,
      });
      const run = service.startRun({
        conversationId: conversation.id,
        kind: "agent",
        runtimeId: "codex",
      });
      const session = service.startSession({
        runId: run.id,
        runtimeId: "codex",
        workspaceId: workspace.id,
        resumeId,
      });
      service.transitionSession(session.id, "starting");
      service.transitionSession(session.id, "running");
      return session;
    };
    const resumable = makeSession("resume-1");
    const orphan = makeSession();
    service.requestInput(resumable.id, {
      requestId: "stale",
      prompt: "Old approval",
      kind: "approval",
    });
    service.repository.transitionSession(resumable.id, "running", {
      processId: 123,
    });
    const updatedWorkspace = service.selectWorkspace({
      id: workspace.id,
      root: process.cwd(),
      approvalMode: "never",
    });
    assert.equal(updatedWorkspace.approvalMode, "never");
    const recovered = service.recover();
    assert.equal(recovered.length, 2);
    assert.equal(service.session(resumable.id).status, "interrupted");
    assert.equal(service.session(resumable.id).processId, null);
    assert.equal(service.session(orphan.id).status, "orphaned");
    assert.equal(
      service.repository.inputRequest(resumable.id, "stale").status,
      "cancelled",
    );
    assert.ok(
      emitted.some((event) => event.payload?.reason === "server_restart"),
    );
  } finally {
    close();
  }
});
