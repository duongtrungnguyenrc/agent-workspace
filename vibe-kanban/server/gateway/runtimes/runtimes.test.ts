import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
// @ts-expect-error production migrations intentionally live in JavaScript
import { openDb } from "../../../cli/domain.mjs";
import { createGatewayPersistence } from "../persistence/service.ts";
import {
  claudeRuntime,
  codexBehaviourArgs,
  codexProviderArgs,
  codexRuntime,
} from "./adapters.ts";
import { createRuntimeManager } from "./service.ts";

const waitFor = async (check: () => boolean, timeout = 3000) => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout)
      throw new Error("timed out waiting for runtime");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "vk-runtime-"));
  const previous = process.env.VIBE_KANBAN_DB;
  process.env.VIBE_KANBAN_DB = join(directory, "test.sqlite");
  const db = openDb();
  const persistence = createGatewayPersistence(db);
  const conversation = persistence.createConversation({
    title: "Runtime test",
  });
  const workspace = persistence.selectWorkspace({
    root: directory,
    approvalMode: "never",
  });
  const createSession = () => {
    const run = persistence.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    return persistence.startSession({
      runId: run.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
  };
  const close = () => {
    db.close();
    if (previous === undefined) delete process.env.VIBE_KANBAN_DB;
    else process.env.VIBE_KANBAN_DB = previous;
    rmSync(directory, { recursive: true, force: true });
  };
  return { persistence, createSession, close };
}

const fixtureRuntime: any = {
  id: "codex",
  name: "Fixture",
  executable: process.execPath,
  detectArgs: ["--version"],
  buildArgs(input: any) {
    if (input.prompt === "wait") return ["-e", "setInterval(()=>{},1000)"];
    const script = [
      `console.log(JSON.stringify({type:'resume',resumeId:'fixture-resume'}))`,
      `console.log(JSON.stringify({type:'output',text:process.env.VK_RUNTIME_TEST_SECRET||'safe'}))`,
      `console.log(JSON.stringify({type:'tool',id:'tool-fixture'}))`,
      `console.log(JSON.stringify({type:'usage'}))`,
    ].join(";");
    return ["-e", script];
  },
  parseLine(line: string) {
    const event = JSON.parse(line);
    if (event.type === "resume")
      return [
        { type: "runtime.resume", payload: { resumeId: event.resumeId } },
      ];
    if (event.type === "output")
      return [
        {
          type: "output.delta",
          payload: { channel: "answer", delta: event.text },
        },
      ];
    if (event.type === "tool")
      return [
        {
          type: "tool.activity",
          payload: {
            id: event.id,
            name: "fixture",
            status: "completed",
            summary: "done",
          },
        },
      ];
    if (event.type === "usage")
      return [
        {
          type: "usage.updated",
          payload: {
            inputTokens: 2,
            cachedInputTokens: 1,
            outputTokens: 3,
            final: true,
          },
        },
      ];
    return [];
  },
};

test("runtime manager detects, launches, normalizes, persists, and allowlists environment", async () => {
  const { persistence, createSession, close } = setup();
  const previousSecret = process.env.VK_RUNTIME_TEST_SECRET;
  const previousApiKey = process.env.VK_RUNTIME_TEST_API_KEY;
  process.env.VK_RUNTIME_TEST_SECRET = "must-not-leak";
  process.env.VK_RUNTIME_TEST_API_KEY = "custom-provider-key";
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
    });
    assert.equal(manager.list()[0].available, true);
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "finish" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    assert.equal(persistence.session(session.id).resumeId, "fixture-resume");
    const events = persistence.events(session.runId);
    assert.equal(
      events.find((event: any) => event.type === "output.delta")?.payload.delta,
      "safe",
    );
    assert.equal(persistence.repository.usage(session.runId).totalTokens, 5);
    assert.equal(
      persistence.repository.tools(session.runId)[0].name,
      "fixture",
    );
  } finally {
    if (previousSecret === undefined) delete process.env.VK_RUNTIME_TEST_SECRET;
    else process.env.VK_RUNTIME_TEST_SECRET = previousSecret;
    if (previousApiKey === undefined)
      delete process.env.VK_RUNTIME_TEST_API_KEY;
    else process.env.VK_RUNTIME_TEST_API_KEY = previousApiKey;
    close();
  }
});

test("runtime environment accepts routed custom credentials without inheriting host credentials", async () => {
  const { persistence, createSession, close } = setup();
  const previousSecret = process.env.VK_RUNTIME_TEST_SECRET;
  const previousAiKey = process.env.BNK_ROUTER_AI_KEY;
  process.env.VK_RUNTIME_TEST_SECRET = "blocked";
  process.env.BNK_ROUTER_AI_KEY = "host-must-not-leak";
  const environmentRuntime: any = {
    ...fixtureRuntime,
    buildArgs: () => [
      "-e",
      `console.log(JSON.stringify({type:'output',text:JSON.stringify({blocked:Boolean(process.env.VK_RUNTIME_TEST_SECRET),routed:process.env.BNK_ROUTER_AI_KEY==='routed-custom-provider-key',host:process.env.BNK_ROUTER_AI_KEY==='host-must-not-leak'})}))`,
    ],
  };
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [environmentRuntime],
      withLaunchConfig: (_input, action) =>
        action({
          model: "configured-model",
          environment: { BNK_ROUTER_AI_KEY: "routed-custom-provider-key" },
        }),
    });
    const session = createSession();
    await manager.launch({
      sessionId: session.id,
      prompt: "check env",
      model: "model-route",
    });
    await waitFor(() => persistence.session(session.id).status === "completed");
    assert.equal(
      persistence
        .events(session.runId)
        .find((event: any) => event.type === "output.delta")?.payload.delta,
      JSON.stringify({ blocked: false, routed: true, host: false }),
    );
  } finally {
    if (previousSecret === undefined) delete process.env.VK_RUNTIME_TEST_SECRET;
    else process.env.VK_RUNTIME_TEST_SECRET = previousSecret;
    if (previousAiKey === undefined) delete process.env.BNK_ROUTER_AI_KEY;
    else process.env.BNK_ROUTER_AI_KEY = previousAiKey;
    close();
  }
});

test("runtime cancellation terminates the child and reaches cancelled", async () => {
  const { persistence, createSession, close } = setup();
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      killAfterMs: 100,
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "wait" });
    await waitFor(() => persistence.session(session.id).status === "running");
    await manager.cancel(session.id);
    await waitFor(() => persistence.session(session.id).status === "cancelled");
    assert.equal(manager.active().length, 0);
  } finally {
    close();
  }
});

test("one-shot runtimes receive EOF so argument-based prompts can start", async () => {
  const { persistence, createSession, close } = setup();
  const eofRuntime: any = {
    id: "codex",
    name: "EOF fixture",
    executable: process.execPath,
    detectArgs: ["--version"],
    buildArgs: () => [
      "-e",
      "process.stdin.resume();process.stdin.once('end',()=>console.log(JSON.stringify({type:'output',text:'started'})))",
    ],
    parseLine: fixtureRuntime.parseLine,
  };
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [eofRuntime],
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "hello" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    assert.equal(
      persistence
        .events(session.runId)
        .find((event: any) => event.type === "output.delta")?.payload.delta,
      "started",
    );
  } finally {
    close();
  }
});

test("a thread the runtime no longer has is replaced by a fresh one carrying the conversation", async () => {
  const { persistence, close } = setup();
  try {
    const conversation = persistence.createConversation({
      title: "Continuity",
    });
    const workspace = persistence.selectWorkspace({
      root: process.cwd(),
      approvalMode: "never",
    });
    const first = persistence.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    const done = persistence.startSession({
      runId: first.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
    persistence.transitionSession(done.id, "starting", {
      resumeId: "thread-gone",
    });
    persistence.transitionSession(done.id, "running");
    persistence.transitionSession(done.id, "completed");
    persistence.repository.appendMessage({
      conversationId: conversation.id,
      runId: first.id,
      role: "user",
      content: "rename the toolbar",
    });
    persistence.repository.appendMessage({
      conversationId: conversation.id,
      runId: first.id,
      role: "assistant",
      content: "Renamed it.",
    });

    const next = persistence.startRun({
      conversationId: conversation.id,
      kind: "agent",
      runtimeId: "codex",
    });
    const session = persistence.startSession({
      runId: next.id,
      runtimeId: "codex",
      workspaceId: workspace.id,
    });
    assert.equal(
      session.resumeId,
      "thread-gone",
      "the session inherits the thread before anything is launched",
    );

    const attempts: Array<string | undefined> = [];
    const prompts: string[] = [];
    const preferred: any = {
      id: "codex",
      name: "Preferred",
      backend: "app-server",
      detect: () => ({
        id: "codex",
        name: "Preferred",
        backend: "app-server",
        available: true,
        version: "fixture",
        supportsResume: true,
        supportsStructuredEvents: true,
      }),
      async launch(input: any) {
        attempts.push(input.resumeId);
        prompts.push(input.prompt);
        if (input.resumeId) throw new Error("thread not found");
        return {
          input() {},
          async cancel() {},
          done: Promise.resolve({ status: "completed" }),
          hasSideEffects: () => false,
        };
      },
    };
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      backends: [preferred],
    });
    await manager.launch({
      sessionId: session.id,
      prompt: "and now the sidebar",
    });
    await waitFor(() => persistence.session(session.id).status === "completed");

    assert.deepEqual(
      attempts,
      ["thread-gone", undefined],
      "the stale thread is tried once, then dropped",
    );
    assert.match(prompts[1], /Earlier in this conversation/);
    assert.match(prompts[1], /rename the toolbar[\s\S]*and now the sidebar/);
    const notice = persistence
      .events(next.id)
      .find((event: any) => event.type === "runtime.context");
    assert.match(notice.payload.reason, /could not be resumed/);
    assert.equal(
      persistence.session(session.id).resumeId,
      null,
      "the thread is forgotten so the next run starts clean",
    );
  } finally {
    close();
  }
});

test("runtime manager falls back only when the preferred backend fails before output", async () => {
  const { persistence, createSession, close } = setup();
  try {
    const failure = Object.assign(new Error("SDK startup failed"), {
      fallbackEligible: true,
    });
    const preferred: any = {
      id: "codex",
      name: "Preferred",
      backend: "sdk",
      detect: () => ({
        id: "codex",
        name: "Preferred",
        backend: "sdk",
        available: true,
        version: "fixture",
        supportsResume: true,
        supportsStructuredEvents: true,
      }),
      async launch() {
        return {
          input() {},
          async cancel() {},
          done: Promise.resolve({ status: "failed", error: failure }),
          hasSideEffects: () => false,
        };
      },
    };
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      backends: [preferred],
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "finish" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    const backendEvents = persistence
      .events(session.runId)
      .filter((event: any) => event.type === "runtime.backend");
    assert.deepEqual(
      backendEvents.map((event: any) => event.payload.backend),
      ["sdk", "cli"],
    );
    assert.match(backendEvents[1].payload.reason, /SDK startup failed/);
  } finally {
    close();
  }
});

test("runtime manager does not replay a failed preferred backend after output", async () => {
  const { persistence, createSession, close } = setup();
  try {
    const failure = Object.assign(new Error("late failure"), {
      fallbackEligible: false,
    });
    const preferred: any = {
      id: "codex",
      name: "Preferred",
      backend: "sdk",
      detect: () => ({
        id: "codex",
        name: "Preferred",
        backend: "sdk",
        available: true,
        version: "fixture",
        supportsResume: true,
        supportsStructuredEvents: true,
      }),
      async launch(input: any) {
        input.emit({
          type: "output.delta",
          payload: { channel: "answer", delta: "started" },
        });
        return {
          input() {},
          async cancel() {},
          done: Promise.resolve({ status: "failed", error: failure }),
          hasSideEffects: () => false,
        };
      },
    };
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      backends: [preferred],
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "finish" });
    await waitFor(() => persistence.session(session.id).status === "failed");
    assert.deepEqual(
      persistence
        .events(session.runId)
        .filter((event: any) => event.type === "runtime.backend")
        .map((event: any) => event.payload.backend),
      ["sdk"],
    );
    assert.equal(
      persistence
        .events(session.runId)
        .filter((event: any) => event.type === "output.delta").length,
      1,
    );
  } finally {
    close();
  }
});

test("runtime manager disposes a backend that finishes launching after cancellation", async () => {
  const { persistence, createSession, close } = setup();
  try {
    let resolveLaunch!: (handle: any) => void;
    let cancelled = 0;
    let closed = 0;
    const preferred: any = {
      id: "codex",
      name: "Delayed",
      backend: "app-server",
      detect: () => ({
        id: "codex",
        name: "Delayed",
        backend: "app-server",
        available: true,
        version: "fixture",
        supportsResume: true,
        supportsStructuredEvents: true,
      }),
      launch: () =>
        new Promise((resolve) => {
          resolveLaunch = resolve;
        }),
    };
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      backends: [preferred],
    });
    const session = createSession();
    const launching = manager.launch({ sessionId: session.id, prompt: "wait" });
    await waitFor(() => persistence.session(session.id).status === "starting");
    await manager.cancel(session.id);
    resolveLaunch({
      input() {},
      async cancel() {
        cancelled += 1;
      },
      async close() {
        closed += 1;
      },
      done: new Promise(() => undefined),
    });
    const result = await launching;
    assert.equal(result.status, "cancelled");
    assert.equal(cancelled, 1);
    assert.equal(closed, 1);
    assert.equal(manager.active().length, 0);
    assert.equal(
      persistence
        .events(session.runId)
        .some((event: any) => event.type === "runtime.backend"),
      false,
    );
  } finally {
    close();
  }
});

test("runtime manager routes backend input cancellation into durable cleanup", async () => {
  const { persistence, createSession, close } = setup();
  try {
    const preferred: any = {
      id: "codex",
      name: "Input fixture",
      backend: "app-server",
      detect: () => ({
        id: "codex",
        name: "Input fixture",
        backend: "app-server",
        available: true,
        version: "fixture",
        supportsResume: true,
        supportsStructuredEvents: true,
      }),
      async launch(input: any) {
        input.emit({
          type: "input.requested",
          payload: {
            requestId: "request-1",
            kind: "approval",
            prompt: "Approve?",
          },
        });
        input.emit({
          type: "input.cancelled",
          payload: { requestId: "request-1", reason: "backend_abort" },
        });
        return {
          input() {},
          async cancel() {},
          done: new Promise(() => undefined),
        };
      },
    };
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      backends: [preferred],
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "wait" });
    assert.equal(
      persistence.repository.inputRequest(session.id, "request-1").status,
      "cancelled",
    );
    assert.equal(persistence.session(session.id).status, "running");
    assert.equal(
      persistence
        .events(session.runId)
        .some(
          (event: any) =>
            event.type === "input.cancelled" &&
            event.payload.requestId === "request-1",
        ),
      true,
    );
    await manager.cancel(session.id);
  } finally {
    close();
  }
});

test("a launch that resolved no provider records why, so a configured provider that nothing reaches is not silent", async () => {
  const { persistence, createSession, close } = setup();
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      unroutedNotice: () => "No provider was applied",
      withLaunchConfig: (_input, action) =>
        action({ model: "configured-model" }),
    });
    const unrouted = createSession();
    await manager.launch({ sessionId: unrouted.id, prompt: "hello" });
    await waitFor(
      () => persistence.session(unrouted.id).status === "completed",
    );
    const notices = persistence
      .events(unrouted.runId)
      .filter((event: any) => event.type === "route.selected");
    assert.equal(notices.length, 1);
    assert.match(notices[0].payload.reason, /No provider was applied/);

    const routed = createSession();
    await manager.launch({
      sessionId: routed.id,
      prompt: "hello",
      model: "model-route",
      provider: {
        id: "router",
        name: "Router",
        protocol: "openai-compatible",
        baseUrl: "https://router.test/v1",
        authVar: "ROUTER_API_KEY",
        wireApi: "chat",
      },
    });
    await waitFor(() => persistence.session(routed.id).status === "completed");
    assert.equal(
      persistence
        .events(routed.runId)
        .some((event: any) => event.type === "route.selected"),
      false,
      "a routed run needs no warning",
    );
  } finally {
    close();
  }
});

test("the agent settings a run carries reach Codex on the command line", () => {
  const workspace = {
    root: "/tmp/workspace",
    permissionMode: "workspace-write",
    approvalMode: "on-request",
    networkMode: "enabled",
    reasoningEffort: "high",
    webSearch: true,
  };
  const args = codexRuntime.buildArgs({
    sessionId: "s",
    prompt: "work",
    workspace,
  } as any);
  const overrides = args.filter(
    (value, index) => args[index - 1] === "--config",
  );
  assert.ok(overrides.includes('model_reasoning_effort="high"'));
  assert.ok(overrides.includes("tools.web_search=true"));

  // Searching the web needs the network, and an unset effort falls back to the middle.
  const restricted = codexBehaviourArgs({
    reasoningEffort: "high",
    webSearch: true,
    networkMode: "restricted",
  });
  assert.ok(restricted.includes("tools.web_search=false"));
  assert.ok(codexBehaviourArgs({}).includes('model_reasoning_effort="medium"'));
  assert.ok(
    codexBehaviourArgs({ reasoningEffort: "extreme" as any }).includes(
      'model_reasoning_effort="medium"',
    ),
  );
});

test("a run routed to a configured provider tells Codex which provider to use instead of trusting the host config", () => {
  const workspace = {
    root: "/tmp/workspace",
    permissionMode: "workspace-write",
    approvalMode: "on-request",
    networkMode: "enabled",
  };
  const provider = {
    id: "team.router",
    name: "Team router",
    protocol: "openai-compatible",
    baseUrl: "https://router.test/v1",
    authVar: "ROUTER_API_KEY",
    wireApi: "responses",
  };
  const args = codexRuntime.buildArgs({
    sessionId: "s",
    prompt: "work",
    model: "vendor/model-1",
    provider,
    workspace,
  } as any);
  const pairs = args.filter((value, index) => args[index - 1] === "--config");
  assert.ok(
    pairs.includes('model_provider="team_router"'),
    "the dotted provider id is turned into a usable config key",
  );
  assert.ok(
    pairs.includes(
      'model_providers.team_router.base_url="https://router.test/v1"',
    ),
  );
  assert.ok(
    pairs.includes('model_providers.team_router.env_key="ROUTER_API_KEY"'),
  );
  assert.ok(pairs.includes('model_providers.team_router.wire_api="responses"'));
  assert.ok(
    args.indexOf("--model") < args.indexOf("work"),
    "the prompt stays last",
  );

  const withoutCredential = codexRuntime.buildArgs({
    sessionId: "s",
    prompt: "work",
    provider: { ...provider, authVar: "" },
    workspace,
  } as any);
  assert.equal(
    withoutCredential.some((value) =>
      value.startsWith("model_providers.team_router.env_key"),
    ),
    false,
    "an unset credential must not ask Codex for a variable that is never injected",
  );

  // Codex cannot speak to an Anthropic endpoint, and an unrouted run keeps whatever the host config selects.
  assert.deepEqual(
    codexProviderArgs({ ...provider, protocol: "anthropic-compatible" }),
    [],
  );
  assert.deepEqual(codexProviderArgs(undefined), []);
});

test("Codex and Claude adapters build resumable commands and normalize structured events", () => {
  const workspace = {
    root: "/tmp/workspace",
    permissionMode: "workspace-write",
    approvalMode: "on-request",
  };
  assert.deepEqual(
    codexRuntime
      .buildArgs({
        sessionId: "s",
        prompt: "continue",
        resumeId: "thread-1",
        workspace,
      })
      .slice(0, 6),
    ["exec", "--json", "--color", "never", "--skip-git-repo-check", "resume"],
  );
  assert.ok(
    claudeRuntime
      .buildArgs({
        sessionId: "s",
        prompt: "continue",
        resumeId: "session-1",
        workspace,
      })
      .includes("--resume"),
  );
  assert.equal(
    codexRuntime.parseLine(
      JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
    )[0].payload.resumeId,
    "thread-1",
  );
  assert.deepEqual(
    codexRuntime.parseLine(
      JSON.stringify({
        type: "item.completed",
        item: { type: "error", message: "Missing environment variable" },
      }),
    )[0],
    {
      type: "run.error",
      payload: {
        code: "runtime_failed",
        message: "Missing environment variable",
        retryable: false,
      },
    },
  );
  assert.deepEqual(
    codexRuntime.parseLine(
      JSON.stringify({
        type: "turn.failed",
        error: { message: "Provider failed" },
      }),
    )[0],
    {
      type: "run.error",
      payload: {
        code: "runtime_failed",
        message: "Provider failed",
        retryable: false,
      },
    },
  );
  assert.equal(
    claudeRuntime
      .parseLine(
        JSON.stringify({
          type: "stream_event",
          session_id: "session-1",
          event: { delta: { text: "hello" } },
        }),
      )
      .some((event) => event.type === "output.delta"),
    true,
  );
});

test(
  "installed Codex and Claude Code runtimes are detectable",
  { skip: process.env.VK_REAL_RUNTIME_TESTS !== "1" },
  () => {
    const { persistence, close } = setup();
    try {
      const detected = createRuntimeManager(persistence).list();
      assert.equal(
        detected.find((runtime: any) => runtime.id === "codex")?.available,
        true,
      );
      assert.equal(
        detected.find((runtime: any) => runtime.id === "claude-code")
          ?.available,
        true,
      );
    } finally {
      close();
    }
  },
);

test("a provider-declared console environment reaches the CLI runtime", async () => {
  const { persistence, createSession, close } = setup();
  const consoleRuntime: any = {
    ...fixtureRuntime,
    buildArgs: () => [
      "-e",
      `console.log(JSON.stringify({type:'output',text:JSON.stringify({base:process.env.ROUTER_BASE_URL||'',key:process.env.ROUTER_API_KEY||'',profile:process.env.ROUTER_PROFILE||''})}))`,
    ],
  };
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [consoleRuntime],
      withLaunchConfig: (_input, action) =>
        action({
          model: "anthropic/claude-sonnet",
          environment: {
            ROUTER_PROFILE: "team",
            ROUTER_BASE_URL: "https://router.test/v1",
            ROUTER_API_KEY: "routed-secret",
          },
          allowEnv: ["ROUTER_BASE_URL", "ROUTER_API_KEY", "ROUTER_PROFILE"],
          secretEnv: ["ROUTER_API_KEY"],
        }),
    });
    const session = createSession();
    await manager.launch({
      sessionId: session.id,
      prompt: "check env",
      model: "router-sonnet",
    });
    await waitFor(() => persistence.session(session.id).status === "completed");
    // The CLI echoed what it was given, and the recorded event shows the secret scrubbed on the way into storage.
    const delta = persistence
      .events(session.runId)
      .find((event: any) => event.type === "output.delta")?.payload.delta;
    assert.deepEqual(JSON.parse(String(delta)), {
      base: "https://router.test/v1",
      key: "[REDACTED]",
      profile: "team",
    });
  } finally {
    close();
  }
});

test("an undeclared variable is still dropped, so a provider cannot widen the runtime environment by accident", async () => {
  const { persistence, createSession, close } = setup();
  const consoleRuntime: any = {
    ...fixtureRuntime,
    buildArgs: () => [
      "-e",
      `console.log(JSON.stringify({type:'output',text:JSON.stringify({declared:process.env.ROUTER_BASE_URL||'',undeclared:process.env.SOME_OTHER_SETTING||''})}))`,
    ],
  };
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [consoleRuntime],
      withLaunchConfig: (_input, action) =>
        action({
          model: "m",
          environment: {
            ROUTER_BASE_URL: "https://router.test",
            SOME_OTHER_SETTING: "leaked",
          },
          allowEnv: ["ROUTER_BASE_URL"],
        }),
    });
    const session = createSession();
    await manager.launch({
      sessionId: session.id,
      prompt: "check env",
      model: "route",
    });
    await waitFor(() => persistence.session(session.id).status === "completed");
    const delta = persistence
      .events(session.runId)
      .find((event: any) => event.type === "output.delta")?.payload.delta;
    assert.deepEqual(JSON.parse(String(delta)), {
      declared: "https://router.test",
      undeclared: "",
    });
  } finally {
    close();
  }
});

test("tags a person wrote reach the runtime expanded, and the run records what they were", async () => {
  const { persistence, createSession, close } = setup();
  const seen: Array<{ text: string; root: string }> = [];
  const prompts: string[] = [];
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [
        {
          ...fixtureRuntime,
          buildArgs(input: any) {
            prompts.push(input.prompt);
            return fixtureRuntime.buildArgs(input);
          },
        },
      ],
      expandPrompt: (text, root) => {
        seen.push({ text, root });
        return {
          prompt: `${text}\n\n# Tagged context\nRun the documentation workflow.`,
          resolved: [{ kind: "skill", id: "documenter" }],
        };
      },
    });
    const session = createSession();
    await manager.launch({
      sessionId: session.id,
      prompt: "follow /skill:documenter",
    });
    await waitFor(() => persistence.session(session.id).status === "completed");
    assert.equal(seen[0].text, "follow /skill:documenter");
    assert.ok(seen[0].root);
    assert.ok(prompts[0].includes("Run the documentation workflow."));
    // The transcript says which skill was pulled in, so the expansion is not invisible.
    const tagged = persistence
      .events(session.runId)
      .find((event: any) => event.type === "context.tagged");
    assert.deepEqual(tagged.payload.items, [
      { kind: "skill", id: "documenter" },
    ]);
    assert.equal(tagged.payload.reason, "documenter (skill)");
  } finally {
    close();
  }
});

test("a tag that cannot be looked up never costs the message", async () => {
  const { persistence, createSession, close } = setup();
  const prompts: string[] = [];
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [
        {
          ...fixtureRuntime,
          buildArgs(input: any) {
            prompts.push(input.prompt);
            return fixtureRuntime.buildArgs(input);
          },
        },
      ],
      expandPrompt: () => {
        throw new Error("the catalog is unavailable");
      },
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "/skill:missing" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    assert.equal(prompts[0], "/skill:missing");
  } finally {
    close();
  }
});

test("an unrouted Codex run carries the one key its own configuration names, and nothing else", async () => {
  const { persistence, createSession, close } = setup();
  const previous = process.env.VK_CODEX_HOST_KEY;
  const previousOther = process.env.VK_CODEX_OTHER_API_KEY;
  process.env.VK_CODEX_HOST_KEY = "from-the-host";
  process.env.VK_CODEX_OTHER_API_KEY = "must-not-leak";
  const reportingRuntime: any = {
    ...fixtureRuntime,
    buildArgs: () => [
      "-e",
      // Booleans, not the values: a carried key is registered as sensitive and would come back redacted.
      `console.log(JSON.stringify({type:'output',text:JSON.stringify({carried:process.env.VK_CODEX_HOST_KEY==='from-the-host',other:Boolean(process.env.VK_CODEX_OTHER_API_KEY)})}))`,
    ],
  };
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [reportingRuntime],
      inheritedCredential: () => ({
        status: "inherited",
        config: {
          configPath: "/home/someone/.codex/config.toml",
          provider: "router",
          envKey: "VK_CODEX_HOST_KEY",
        },
        value: String(process.env.VK_CODEX_HOST_KEY),
      }),
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "go" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    const events = persistence.events(session.runId);
    const reported = JSON.parse(
      events.find((event: any) => event.type === "output.delta")?.payload.delta,
    );
    assert.equal(reported.carried, true);
    // Only the variable that configuration names: the rest of the host environment stays out as before.
    assert.equal(reported.other, false);
    // The conversation says which credential the run actually used, so the fallback is not silent.
    assert.ok(
      events.some(
        (event: any) =>
          event.type === "runtime.credential" &&
          /VK_CODEX_HOST_KEY/.test(event.payload.reason),
      ),
    );
  } finally {
    if (previous === undefined) delete process.env.VK_CODEX_HOST_KEY;
    else process.env.VK_CODEX_HOST_KEY = previous;
    if (previousOther === undefined) delete process.env.VK_CODEX_OTHER_API_KEY;
    else process.env.VK_CODEX_OTHER_API_KEY = previousOther;
    close();
  }
});

test("a run whose own configuration names a variable this machine lacks says so before it fails", async () => {
  const { persistence, createSession, close } = setup();
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      inheritedCredential: () => ({
        status: "unset",
        config: {
          configPath: "/home/someone/.codex/config.toml",
          provider: "router",
          envKey: "VK_CODEX_ABSENT_KEY",
        },
      }),
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "go" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    const notice = persistence
      .events(session.runId)
      .find(
        (event: any) =>
          event.type === "runtime.credential" &&
          /VK_CODEX_ABSENT_KEY/.test(event.payload.reason),
      );
    assert.ok(
      notice,
      "the run should name the variable rather than leave it to the runtime",
    );
    assert.match(notice.payload.reason, /Session settings/);
  } finally {
    close();
  }
});

test("a routed run resolves its own credential and never reaches for the host's", async () => {
  const { persistence, createSession, close } = setup();
  const previous = process.env.VK_CODEX_HOST_KEY;
  process.env.VK_CODEX_HOST_KEY = "must-not-leak";
  const reportingRuntime: any = {
    ...fixtureRuntime,
    buildArgs: () => [
      "-e",
      `console.log(JSON.stringify({type:'output',text:JSON.stringify({host:Boolean(process.env.VK_CODEX_HOST_KEY),routed:process.env.VK_ROUTED_API_KEY==='from-the-vault'})}))`,
    ],
  };
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [reportingRuntime],
      withLaunchConfig: (_input, action) =>
        action({
          model: "configured-model",
          environment: { VK_ROUTED_API_KEY: "from-the-vault" },
          allowEnv: ["VK_ROUTED_API_KEY"],
          secretEnv: ["VK_ROUTED_API_KEY"],
          provider: {
            id: "router",
            name: "Router",
            protocol: "openai-compatible",
            baseUrl: "https://gateway.example.com/v1",
            authVar: "VK_ROUTED_API_KEY",
            wireApi: "responses",
          },
        }),
      inheritedCredential: () => {
        throw new Error("a routed run must not read the host configuration");
      },
    });
    const session = createSession();
    await manager.launch({
      sessionId: session.id,
      prompt: "go",
      model: "configured-model",
    });
    await waitFor(() => persistence.session(session.id).status === "completed");
    const reported = JSON.parse(
      persistence
        .events(session.runId)
        .find((event: any) => event.type === "output.delta")?.payload.delta,
    );
    assert.equal(reported.routed, true);
    assert.equal(reported.host, false);
  } finally {
    if (previous === undefined) delete process.env.VK_CODEX_HOST_KEY;
    else process.env.VK_CODEX_HOST_KEY = previous;
    close();
  }
});

test("a provider Codex cannot be told about is refused rather than left to the host configuration", async () => {
  const { persistence, createSession, close } = setup();
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [fixtureRuntime],
      withLaunchConfig: (_input, action) =>
        action({
          model: "claude-sonnet-5",
          environment: { ANTHROPIC_AUTH_TOKEN: "from-the-vault" },
          allowEnv: ["ANTHROPIC_AUTH_TOKEN"],
          secretEnv: ["ANTHROPIC_AUTH_TOKEN"],
          provider: {
            id: "anthropic-gateway",
            name: "Anthropic Gateway",
            protocol: "anthropic-compatible",
            baseUrl: "https://gateway.example.com",
            authVar: "ANTHROPIC_AUTH_TOKEN",
            wireApi: "responses",
          },
        }),
    });
    const session = createSession();
    await assert.rejects(
      manager.launch({
        sessionId: session.id,
        prompt: "go",
        model: "claude-sonnet-5",
      }),
      /Codex cannot use the anthropic-compatible provider/,
    );
    // The run says which pairing is impossible, instead of Codex complaining about a variable nobody chose.
    const failure = persistence
      .events(session.runId)
      .find((event: any) => event.type === "run.error");
    assert.match(failure.payload.message, /Anthropic Gateway/);
    assert.match(failure.payload.message, /switch the runtime to Claude/);
    assert.equal(persistence.session(session.id).status, "failed");
  } finally {
    close();
  }
});

test("a Codex run is pointed at the home Vibe Kanban owns, not the one this machine uses by hand", async () => {
  const { persistence, createSession, close } = setup();
  const managedRoot = mkdtempSync(join(tmpdir(), "vk-codex-home-"));
  const previous = process.env.CODEX_HOME;
  delete process.env.CODEX_HOME;
  const reportingRuntime: any = {
    ...fixtureRuntime,
    buildArgs: () => [
      "-e",
      `console.log(JSON.stringify({type:'output',text:process.env.CODEX_HOME||''}))`,
    ],
  };
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [reportingRuntime],
      codexHomeRoot: managedRoot,
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "go" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    const reported = persistence
      .events(session.runId)
      .find((event: any) => event.type === "output.delta")?.payload.delta;
    assert.equal(reported, managedRoot);
    // The home exists and says what it is, so a person who finds it knows why.
    assert.match(
      readFileSync(join(managedRoot, "config.toml"), "utf8"),
      /Written by Vibe Kanban/,
    );
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(managedRoot, { recursive: true, force: true });
    close();
  }
});

test("an operator who named a Codex home keeps it, and nothing is created behind their back", async () => {
  const { persistence, createSession, close } = setup();
  const managedRoot = join(
    mkdtempSync(join(tmpdir(), "vk-codex-home-")),
    "managed",
  );
  const chosen = mkdtempSync(join(tmpdir(), "vk-codex-chosen-"));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = chosen;
  const reportingRuntime: any = {
    ...fixtureRuntime,
    buildArgs: () => [
      "-e",
      `console.log(JSON.stringify({type:'output',text:process.env.CODEX_HOME||''}))`,
    ],
  };
  try {
    const manager = createRuntimeManager(persistence, {
      runtimes: [reportingRuntime],
      codexHomeRoot: managedRoot,
      inheritedCredential: (env: any) => {
        // The credential lookup reads the home the run will actually use.
        assert.equal(env.CODEX_HOME, chosen);
        return { status: "none" };
      },
    });
    const session = createSession();
    await manager.launch({ sessionId: session.id, prompt: "go" });
    await waitFor(() => persistence.session(session.id).status === "completed");
    assert.equal(
      persistence
        .events(session.runId)
        .find((event: any) => event.type === "output.delta")?.payload.delta,
      chosen,
    );
    assert.equal(existsSync(managedRoot), false);
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(chosen, { recursive: true, force: true });
    close();
  }
});
