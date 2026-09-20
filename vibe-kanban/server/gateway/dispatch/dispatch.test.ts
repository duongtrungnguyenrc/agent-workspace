import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// prettier-ignore
// @ts-expect-error production domain is JavaScript without declarations
import { approve, createTicket, loadWorkflow, openDb, ticketWithGuidance } from "../../../cli/domain.mjs";
import { createGatewayPersistence } from "../persistence/service.ts";
import { createOperationsService } from "../operations/service.ts";
import { createDispatchService } from "./service.ts";
import { renderDispatchPrompt } from "./context.ts";

function setup(
  options: {
    launchError?: string;
    launchFailures?: number;
    onInput?: (sessionId: string, value: string) => void;
    operations?: any;
    registry?: any;
    /** Present once the workspace has people in it, which is what turns on turn-taking. */
    members?: Record<string, { id: string; displayName: string; role: string }>;
    /** Present once something decides the shape of the work, which is what an elector is. */
    elect?: (ticketId: number) => Promise<any>;
  } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "vk-dispatch-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const persistence = createGatewayPersistence(db);
  const task = createTicket(db, {
    title: "Approved dispatch",
    type: "task",
    kind: "feature",
    specification: "Implement safely",
    execution_plan: "- [ ] Build\n- [ ] Verify",
    actor: "agent",
  });
  approve(db, task.id, "user");
  const launches: string[] = [];
  let launchFailures = Number(options.launchFailures || 0);
  const runtimes = {
    list: () => [{ id: "codex", available: true }],
    async launch(input: any) {
      launches.push(input.sessionId);
      if (options.launchError || launchFailures > 0) {
        if (launchFailures > 0) launchFailures -= 1;
        throw new Error(options.launchError || "runtime unavailable");
      }
      persistence.transitionSession(input.sessionId, "starting", {
        resumeId: input.resumeId,
      });
      persistence.transitionSession(input.sessionId, "running");
      return persistence.session(input.sessionId);
    },
    input: (sessionId: string, value: string) => {
      options.onInput?.(sessionId, value);
      return { delivered: true };
    },
  };
  const deps = {
    ...(options.members
      ? { memberById: (_db: any, id: string) => options.members![id] || null }
      : {}),
    ticketWithGuidance,
    listInstructions: () => ({
      instructions: [
        { name: "agents", path: "AGENTS.md", content: "Follow workflow gates" },
      ],
    }),
    loadWorkflow,
    getSkill: (name: string) => ({
      name,
      description: name,
      workflow: null,
      documents: [{ path: "SKILL.md", content: name }],
    }),
  };
  const service = createDispatchService({
    db,
    deps,
    persistence,
    runtimes,
    routing: {
      preview: () => ({
        mode: "automatic",
        policyId: "auto",
        selected: { runtimeId: "codex" },
        candidates: [],
        reason: "selected",
      }),
    },
    elect: options.elect,
    registry: options.registry || {
      resolve: () => {
        throw new Error("not used");
      },
    },
    operations: options.operations,
    maxConcurrency: 2,
  });
  const close = () => {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  };
  return { db, persistence, service, taskId: task.id, launches, close };
}

test("dispatch rejects unapproved tickets and builds bounded approved context", () => {
  const { db, service, taskId, close } = setup();
  try {
    db.prepare(
      "UPDATE tickets SET user_reviewed=0,approved_revision_id=NULL WHERE id=?",
    ).run(taskId);
    assert.throws(() => service.contextBuilder.build(taskId), /not approved/);
    approve(db, taskId, "user");
    const context = service.contextBuilder.build(taskId, ["vibe-kanban"]);
    assert.equal(context.ticket.id, taskId);
    assert.match(context.instructions[0].content, /workflow gates/);
    assert.equal(context.skills[0].name, "vibe-kanban");
  } finally {
    close();
  }
});

test("dispatch is idempotent, bounded, attributable, and preserves ticket gates", async () => {
  const { db, persistence, service, taskId, launches, close } = setup();
  try {
    const before = ticketWithGuidance(db, taskId);
    const request = {
      idempotencyKey: "dispatch-once",
      runtimeId: "codex",
      prompt: "Implement",
      workspace: {
        root: process.cwd(),
        permissionMode: "full-workspace",
        networkMode: "enabled",
        approvalMode: "on-request",
      },
      specialists: [{ key: "review" }],
    };
    const first = await service.dispatch(taskId, request);
    const second = await service.dispatch(taskId, request);
    assert.equal(second.idempotent, true);
    assert.equal(first.executions.length, 3);
    assert.equal(launches.length, 2);
    assert.deepEqual(
      first.executions.map((item: any) => item.role),
      ["primary", "specialist", "aggregation"],
    );
    const active = first.executions.filter(
      (item: any) => item.state === "running",
    );
    for (const lease of active) {
      const session = persistence.repository.sessionForRun(lease.runId);
      assert.ok(session);
      persistence.transitionSession(session.id, "completed");
    }
    await service.pump();
    assert.equal(launches.length, 3);
    const after = ticketWithGuidance(db, taskId);
    assert.equal(after.user_reviewed, before.user_reviewed);
    assert.equal(after.approved_revision_id, before.approved_revision_id);
    assert.equal(after.local_review, before.local_review);
    assert.equal(after.commits.length, 0);
    assert.ok(
      after.events.some(
        (event: any) => event.type === "gateway.dispatch_queued",
      ),
    );
  } finally {
    close();
  }
});

test("review feedback puts the agent back to work in the session that did the work", async () => {
  const { persistence, service, taskId, close } = setup();
  try {
    const first = await service.dispatch(taskId, {
      workspace: { root: process.cwd() },
      prompt: "Build it",
    });
    const primary = first.primary!;
    await service.pump();
    const firstRun = persistence.run(primary.runId);
    const session = persistence.repository.sessionForRun(primary.runId)!;
    persistence.transitionSession(session.id, "completed");
    await service.pump();

    const lease = await service.changesRequested(
      taskId,
      "The CSV writer drops the header row.",
    );
    assert.ok(
      lease,
      "a ticket that was implemented by an agent is picked back up",
    );
    const next = persistence.run(lease!.primary!.runId);
    assert.equal(
      next.conversationId,
      firstRun.conversationId,
      "the same conversation, so the agent keeps its own thread",
    );
    assert.notEqual(next.id, firstRun.id);
    assert.match(next.contextSnapshot.dispatch.request, /drops the header row/);
    assert.match(
      next.contextSnapshot.dispatch.request,
      /request local review again/,
    );
    // The new session inherits the thread the previous run left behind.
    assert.equal(
      persistence.repository.sessionForRun(next.id)!.workspaceId,
      session.workspaceId,
    );

    // While that work is running there is nothing to re-trigger, and a ticket no agent touched is left alone.
    assert.equal(await service.changesRequested(taskId, "again"), null);
  } finally {
    close();
  }
});

test("what a person decides on a ticket reaches the agent that is working on it", async () => {
  const delivered: Array<{ sessionId: string; value: string }> = [];
  const { persistence, service, taskId, close } = setup({
    onInput: (sessionId: string, value: string) =>
      delivered.push({ sessionId, value }),
  });
  try {
    const first = await service.dispatch(taskId, {
      workspace: { root: process.cwd() },
      prompt: "Build it",
    });
    await service.pump();
    const session = persistence.repository.sessionForRun(first.primary!.runId)!;

    assert.deepEqual(
      service.notifyTicket(taskId, "A question you asked has been answered."),
      { delivered: 1 },
    );
    assert.equal(delivered[0].sessionId, session.id);
    assert.match(delivered[0].value, /has been answered/);
    // It is recorded on the run as well, so the conversation shows what the agent was told.
    assert.equal(
      persistence
        .events(first.primary!.runId)
        .some((event: any) => event.type === "input.delivered"),
      true,
    );

    // Once the agent has finished there is nobody to tell, and the caller is told that.
    persistence.transitionSession(session.id, "completed");
    await service.pump();
    assert.deepEqual(service.notifyTicket(taskId, "Anything"), {
      delivered: 0,
    });
  } finally {
    close();
  }
});

test("confirming review carries the ticket on in the same session", async () => {
  const { persistence, service, taskId, close } = setup();
  try {
    const first = await service.dispatch(taskId, {
      workspace: { root: process.cwd() },
      prompt: "Build it",
    });
    const primary = first.primary!;
    await service.pump();
    const firstRun = persistence.run(primary.runId);
    persistence.transitionSession(
      persistence.repository.sessionForRun(primary.runId)!.id,
      "completed",
    );
    await service.pump();

    const lease = await service.reviewConfirmed(
      taskId,
      "Looks right, ship it.",
    );
    const next = persistence.run(lease!.primary!.runId);
    assert.equal(
      next.conversationId,
      firstRun.conversationId,
      "the agent keeps the thread it did the work in",
    );
    assert.match(
      next.contextSnapshot.dispatch.request,
      /gate that was blocking this work is open/,
    );
    assert.match(
      next.contextSnapshot.dispatch.request,
      /Looks right, ship it\./,
    );
    assert.match(
      next.contextSnapshot.dispatch.request,
      /Do not redo work that is already done/,
    );
  } finally {
    close();
  }
});

test("a ticket no agent has implemented is left alone when review asks for changes", async () => {
  const { service, taskId, close } = setup();
  try {
    assert.equal(await service.changesRequested(taskId, "please fix"), null);
    assert.equal(await service.reviewConfirmed(taskId, "looks good"), null);
  } finally {
    close();
  }
});

test("interrupted executions become resumable without creating a duplicate run", async () => {
  const { persistence, service, taskId, launches, close } = setup();
  try {
    const result = await service.dispatch(taskId, {
      idempotencyKey: "resume-once",
      runtimeId: "codex",
      workspace: { root: process.cwd() },
    });
    const lease = result.primary;
    assert.ok(lease);
    const session = persistence.repository.sessionForRun(lease.runId);
    assert.ok(session);
    persistence.transitionSession(session.id, "interrupted");
    const reconciled = service
      .executions(taskId)
      .find((item: any) => item.id === lease.id);
    assert.equal(reconciled.state, "expired");
    await service.resume(lease.id);
    assert.equal(launches.length, 2);
    assert.equal(service.repository.get(lease.id)?.state, "running");
    assert.equal(
      persistence.repository.sessionForRun(lease.runId)?.status,
      "running",
    );
  } finally {
    close();
  }
});

test("launch failures terminalize runs so retry remains available", async () => {
  const { persistence, service, taskId, close } = setup({
    launchError: "runtime unavailable",
  });
  try {
    const result = await service.dispatch(taskId, {
      idempotencyKey: "launch-failure",
      runtimeId: "codex",
      workspace: { root: process.cwd() },
    });
    assert.equal(result.primary?.state, "failed");
    assert.equal(persistence.run(result.primary.runId).status, "failed");
    const retry = await service.retry(
      result.primary.id,
      "launch-failure-retry",
    );
    assert.equal(retry?.state, "failed");
  } finally {
    close();
  }
});

test("workflow state and running lease timeouts are enforced", async () => {
  const { db, service, taskId, close } = setup();
  try {
    db.prepare("UPDATE tickets SET status='in_review' WHERE id=?").run(taskId);
    assert.throws(
      () => service.contextBuilder.build(taskId),
      /cannot be dispatched/,
    );
    db.prepare("UPDATE tickets SET status='open' WHERE id=?").run(taskId);
    const result = await service.dispatch(taskId, {
      idempotencyKey: "timeout",
      runtimeId: "codex",
      workspace: { root: process.cwd() },
    });
    assert.ok(result.primary);
    db.prepare(
      "UPDATE gateway_execution_leases SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",
    ).run(result.primary.id);
    await service.pump();
    assert.equal(service.repository.get(result.primary.id)?.state, "cancelled");
  } finally {
    close();
  }
});

test("failed graph creation rolls back earlier executions and heartbeat preserves active runs", async () => {
  const { db, service, taskId, close } = setup();
  try {
    await assert.rejects(
      () =>
        service.dispatch(taskId, {
          idempotencyKey: "partial",
          runtimeId: "codex",
          workspace: { root: process.cwd() },
          specialists: [{ key: "bad", routeId: "missing" }],
        }),
      /not used/,
    );
    assert.equal(service.repository.forTicket(taskId).length, 0);
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS count FROM gateway_runs WHERE ticket_id=?")
        .get(taskId).count,
      0,
    );
    const result = await service.dispatch(taskId, {
      idempotencyKey: "heartbeat",
      runtimeId: "codex",
      workspace: { root: process.cwd() },
    });
    assert.ok(result.primary);
    db.prepare(
      "UPDATE gateway_execution_leases SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",
    ).run(result.primary.id);
    service.heartbeatRun(result.primary.runId);
    await service.pump();
    assert.equal(service.repository.get(result.primary.id)?.state, "running");
  } finally {
    close();
  }
});

test("dispatch applies provider-scoped limits before creating an execution graph", async () => {
  const checked: any[] = [];
  const operations = {
    assertAllowed: (context: any) => {
      checked.push(context);
      throw Object.assign(new Error("provider budget exhausted"), {
        code: "budget_exceeded",
      });
    },
    settings: () => ({}),
  };
  const registry = {
    resolve: (id: string) => ({ model: { id, providerId: "provider-a" } }),
  };
  const { db, service, taskId, close } = setup({ operations, registry });
  try {
    await assert.rejects(
      () =>
        service.dispatch(taskId, {
          idempotencyKey: "provider-limit",
          runtimeId: "codex",
          modelId: "model-a",
          workspace: { root: process.cwd() },
        }),
      /provider budget exhausted/,
    );
    assert.equal(checked[0].providerId, "provider-a");
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS count FROM gateway_runs WHERE ticket_id=?")
        .get(taskId).count,
      0,
    );
  } finally {
    close();
  }
});

test("scoped concurrency queues graph nodes while current limits block retry and resume", async () => {
  let actual: any;
  let blocked = false;
  const operations = {
    assertAllowed: (...args: any[]) => {
      if (blocked)
        throw Object.assign(new Error("budget exhausted"), {
          code: "budget_exceeded",
        });
      return actual.assertAllowed(...args);
    },
    settings: (context: any) => actual.settings(context),
    recordExceeded: (detail: any) => actual.recordExceeded(detail),
  };
  const { db, persistence, service, taskId, close } = setup({ operations });
  try {
    actual = createOperationsService(db, persistence, {
      list: () => ({ providers: [], models: [], routes: [] }),
    });
    actual.saveLimit({ scopeType: "global", maxConcurrency: 1, maxRetries: 2 });
    const result = await service.dispatch(taskId, {
      idempotencyKey: "bounded-graph",
      runtimeId: "codex",
      workspace: { root: process.cwd() },
      specialists: [{ key: "review" }],
    });
    assert.equal(result.executions.length, 3);
    assert.equal(
      result.executions.filter((item: any) => item.state === "running").length,
      1,
    );
    assert.ok(result.executions.some((item: any) => item.state === "pending"));
    const running = result.executions.find(
      (item: any) => item.state === "running",
    );
    const session = persistence.repository.sessionForRun(running.runId);
    assert.ok(session);
    persistence.transitionSession(session.id, "failed");
    await service.pump();
    const failed = service.repository.get(running.id);
    assert.ok(failed);
    blocked = true;
    await assert.rejects(
      () => service.retry(failed.id, "blocked-retry"),
      /budget exhausted/,
    );
    const resumable = result.executions.find(
      (item: any) =>
        item.id !== running.id &&
        service.repository.get(item.id)?.state === "running",
    );
    if (resumable) {
      const resumableSession = persistence.repository.sessionForRun(
        resumable.runId,
      );
      assert.ok(resumableSession);
      persistence.transitionSession(resumableSession.id, "interrupted");
      service.executions(taskId);
      await assert.rejects(
        () => service.resume(resumable.id),
        /budget exhausted/,
      );
    }
  } finally {
    close();
  }
});

test("primary retry reparents aggregation and retry limits cover the whole lineage", async () => {
  let actual: any;
  const operations = {
    assertAllowed: (...args: any[]) => actual.assertAllowed(...args),
    settings: (context: any) => actual.settings(context),
    recordExceeded: (detail: any) => actual.recordExceeded(detail),
  };
  const { db, persistence, service, taskId, close } = setup({
    operations,
    launchFailures: 1,
  });
  try {
    actual = createOperationsService(db, persistence, {
      list: () => ({ providers: [], models: [], routes: [] }),
    });
    actual.saveLimit({ scopeType: "global", maxRetries: 1 });
    const result = await service.dispatch(taskId, {
      idempotencyKey: "retry-graph",
      runtimeId: "codex",
      workspace: { root: process.cwd() },
      specialists: [{ key: "review" }],
    });
    const primary = result.primary;
    assert.ok(primary);
    assert.equal(service.repository.get(primary.id)?.state, "failed");
    const retried = await service.retry(primary.id, "retry-primary");
    assert.ok(retried);
    const aggregation = service.repository
      .forTicket(taskId)
      .find((item: any) => item.role === "aggregation");
    assert.equal(aggregation.parentLeaseId, retried.id);
    await assert.rejects(
      () => service.retry(primary.id, "retry-primary-again"),
      /retry limit of 1 reached/,
    );
    const retriedSession = persistence.repository.sessionForRun(retried.runId);
    assert.ok(retriedSession);
    persistence.transitionSession(retriedSession.id, "completed");
    for (const specialist of service.repository
      .forTicket(taskId)
      .filter(
        (item: any) => item.role === "specialist" && item.state === "running",
      )) {
      const session = persistence.repository.sessionForRun(specialist.runId);
      assert.ok(session);
      persistence.transitionSession(session.id, "completed");
    }
    await service.pump();
    assert.equal(service.repository.get(aggregation.id)?.state, "running");
  } finally {
    close();
  }
});

test("only one person steers a live session, and the input path is where that is enforced", async () => {
  const delivered: string[] = [];
  const PEOPLE = {
    minh: { id: "minh", displayName: "Minh", role: "editor" },
    hoa: { id: "hoa", displayName: "Hoa", role: "editor" },
    linh: { id: "linh", displayName: "Linh", role: "viewer" },
    owner: { id: "owner", displayName: "Owner", role: "owner" },
  };
  const { service, taskId, persistence, close } = setup({
    members: PEOPLE,
    onInput: (_sessionId, value) => delivered.push(value),
  });
  try {
    const dispatched = await service.dispatch(taskId, {});
    const lease = dispatched.primary;
    assert.ok(lease);
    const session = persistence.repository.sessionForRun(lease.runId);
    assert.ok(session);
    const claims = service.claims;
    assert.ok(claims, "a workspace with members has turn-taking");

    // Whoever speaks first into a free session takes it.
    await service.input(
      lease.id,
      "use the existing retry helper",
      undefined,
      PEOPLE.minh,
    );
    assert.deepEqual(delivered, ["use the existing retry helper"]);
    assert.equal(claims.holder(session.id)?.displayName, "Minh");

    // A second editor is refused rather than talked over, and nothing reaches the agent.
    await assert.rejects(
      () =>
        service.input(
          lease.id,
          "no, rewrite it from scratch",
          undefined,
          PEOPLE.hoa,
        ),
      /Minh is steering this session/,
    );
    assert.equal(
      delivered.length,
      1,
      "the refused message must not reach the agent",
    );

    // A viewer cannot steer even a session nobody holds.
    claims.release(session.id, "minh");
    await assert.rejects(
      () => service.input(lease.id, "let me try", undefined, PEOPLE.linh),
      /viewer can watch/,
    );
    assert.equal(delivered.length, 1);

    // The holder keeps going, and the transcript records who said what.
    await service.input(lease.id, "carry on", undefined, PEOPLE.hoa);
    assert.deepEqual(delivered, ["use the existing retry helper", "carry on"]);
    const attributed = persistence
      .events(lease.runId, 0, 1000)
      .filter((event: any) => event.type === "input.attributed")
      .map((event: any) => event.payload.displayName);
    assert.deepEqual(attributed, ["Minh", "Hoa"]);

    // A workspace with no members is unaffected: no actor, no turn-taking.
    await service.input(lease.id, "from the CLI", undefined, null);
    assert.equal(delivered.length, 3);
  } finally {
    close();
  }
});

test("the elector decides the shape of the work, and a caller that already knows is not overruled", async () => {
  const asked: number[] = [];
  const { service, taskId, persistence, close } = setup({
    elect: async (ticketId: number) => {
      asked.push(ticketId);
      return {
        kind: "bugfix",
        workflow: "task-implementation",
        skills: ["vibe-kanban"],
        specialists: [
          { key: "data-path", focus: "where the retry state is written" },
          { key: "callers", focus: "who depends on the current behaviour" },
        ],
      };
    },
  });
  try {
    // Nothing said how to split this, so the elector said.
    const decided = await service.dispatch(taskId, {});
    assert.ok(decided.primary);
    assert.deepEqual(asked, [taskId]);
    const roles = decided.executions.map((lease: any) => lease.role).sort();
    assert.deepEqual(roles, [
      "aggregation",
      "primary",
      "specialist",
      "specialist",
    ]);
    assert.deepEqual(
      decided.executions
        .filter((lease: any) => lease.role === "specialist")
        .map((lease: any) => lease.specialistKey)
        .sort(),
      ["callers", "data-path"],
    );

    // What it decided is on the record, so a person watching can see the shape before anything acts on it.
    const elected = persistence
      .events(decided.primary.runId, 0, 1000)
      .find((event: any) => event.type === "work.elected");
    assert.ok(elected, "the decision has to be visible");
    assert.equal(elected.payload.kind, "bugfix");
    assert.deepEqual(elected.payload.specialists.sort(), [
      "callers",
      "data-path",
    ]);
  } finally {
    close();
  }
});

test("a workspace with nothing to ask still dispatches, undivided", async () => {
  const { service, taskId, close } = setup({
    elect: async () => {
      throw new Error("no model is configured");
    },
  });
  try {
    const result = await service.dispatch(taskId, {});
    assert.ok(result.primary);
    assert.equal(result.primary.role, "primary");
    assert.deepEqual(
      result.executions.map((lease: any) => lease.role),
      ["primary"],
      "an election that cannot happen is not a dispatch that cannot happen",
    );
  } finally {
    close();
  }
});

test("a caller that names its own specialists is left alone", async () => {
  const asked: number[] = [];
  const { service, taskId, close } = setup({
    elect: async (ticketId: number) => {
      asked.push(ticketId);
      return { specialists: [{ key: "chosen-by-model", focus: "x" }] };
    },
  });
  try {
    const result = await service.dispatch(taskId, {
      specialists: [{ key: "chosen-by-caller", focus: "y" }],
    });
    assert.deepEqual(asked, [], "nothing is asked when the answer was given");
    assert.deepEqual(
      result.executions
        .filter((lease: any) => lease.role === "specialist")
        .map((lease: any) => lease.specialistKey),
      ["chosen-by-caller"],
    );
  } finally {
    close();
  }
});

test("an agent on a co-worked ticket is told which part is not its own", () => {
  const solo = renderDispatchPrompt({ ticket: { id: 1 } }, "Do the thing");
  assert.equal(
    solo.includes("co-worked"),
    false,
    "a ticket nobody else is on says nothing about co-work",
  );

  const shared = renderDispatchPrompt(
    {
      ticket: { id: 1 },
      coWork: {
        yourPart: "the retry path",
        with: [
          {
            workspace: "vk-bob",
            theirPart: "the empty states",
            said: [{ from: "vk-bob", text: "backoff is capped at 30s" }],
          },
        ],
      },
    },
    "Do the thing",
  );

  // The division has to be an instruction, not a key in a JSON blob: two agents given the same ticket and no
  // word about each other do the same work twice and then disagree about it.
  assert.match(shared, /co-worked on another machine/);
  assert.match(shared, /vk-bob is taking the empty states/);
  assert.match(shared, /Your part is the retry path; leave the rest to them/);
  assert.match(shared, /do not repeat it/);
  // And what they have already found travels with it.
  assert.match(shared, /backoff is capped at 30s/);
  // What it must never suggest is that their workspace is reachable.
  assert.match(shared, /cannot see or change their workspace/);
});
