import assert from "node:assert/strict";
import test from "node:test";
import {
  claudeSdkOptions,
  createClaudeSdkBackend,
  type ClaudeSdkLaunch,
} from "./claude-sdk.ts";

const waitFor = async (check: () => boolean, timeout = 2000) => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout)
      throw new Error("timed out waiting for Claude SDK fixture");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

function launchInput(
  events: any[] = [],
  overrides: Partial<ClaudeSdkLaunch> = {},
): ClaudeSdkLaunch {
  return {
    sessionId: "session-1",
    prompt: "Start",
    workspace: {
      root: "/tmp/project",
      permissionMode: "workspace-write",
      networkMode: "restricted",
      approvalMode: "on-request",
    },
    emit: (event) => events.push(event),
    ...overrides,
  };
}

function fakeQuery(
  run: (
    params: any,
    state: { interrupted: boolean; closed: boolean },
  ) => AsyncGenerator<any>,
) {
  return (params: any) => {
    const state = { interrupted: false, closed: false };
    const iterator = run(params, state);
    return Object.assign(iterator, {
      async interrupt() {
        state.interrupted = true;
      },
      close() {
        state.closed = true;
        void iterator.return(undefined);
      },
    });
  };
}

test("reasoning effort and web access are part of how a run behaves", () => {
  const deny = async () => ({ behavior: "deny" as const, message: "not used" });
  const searching = claudeSdkOptions(
    launchInput([], {
      workspace: {
        root: "/tmp/project",
        permissionMode: "workspace-write",
        networkMode: "enabled",
        approvalMode: "on-request",
        reasoningEffort: "high",
        webSearch: true,
      },
    }),
    deny,
  ) as any;
  assert.equal(searching.effort, "high");
  assert.deepEqual(searching.disallowedTools, []);

  // Searching needs the network, and the default is neither the deepest nor the cheapest.
  const offline = claudeSdkOptions(
    launchInput([], {
      workspace: {
        root: "/tmp/project",
        permissionMode: "workspace-write",
        networkMode: "restricted",
        approvalMode: "on-request",
        reasoningEffort: "high",
        webSearch: true,
      },
    }),
    deny,
  ) as any;
  assert.deepEqual(offline.disallowedTools, ["WebFetch", "WebSearch"]);
  assert.equal((claudeSdkOptions(launchInput(), deny) as any).effort, "medium");
});

test("a plan the agent keeps for itself is reported as a plan, not as one more tool call", async () => {
  const events: any[] = [];
  const query = fakeQuery(async function* () {
    yield {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "TodoWrite",
            input: {
              todos: [
                { content: "Read the report code", status: "completed" },
                { activeForm: "Adding the CSV writer", status: "in_progress" },
              ],
            },
          },
        ],
      },
    };
    yield {
      type: "result",
      subtype: "success",
      session_id: "session-x",
      usage: {},
    };
  });
  const backend = createClaudeSdkBackend({
    loadSdk: async () => ({ query }) as any,
  });
  const handle = await backend.launch(launchInput(events));
  await waitFor(() => events.some((event) => event.type === "plan.updated"));
  await handle.cancel();
  const plan = events.find((event) => event.type === "plan.updated");
  assert.deepEqual(plan.payload.steps, [
    { text: "Read the report code", status: "completed" },
    { text: "Adding the CSV writer", status: "in_progress" },
  ]);
  assert.equal(
    events.some(
      (event) =>
        event.type === "tool.activity" && event.payload.name === "TodoWrite",
    ),
    false,
  );
});

test("Claude SDK backend streams turns, normalizes tools and usage, and remains open for follow-up input", async () => {
  const events: any[] = [];
  const prompts: string[] = [];
  const query = fakeQuery(async function* ({ prompt }) {
    const input = prompt[Symbol.asyncIterator]();
    prompts.push((await input.next()).value.message.content);
    yield {
      type: "system",
      subtype: "init",
      session_id: "claude-session",
      model: "sonnet",
    };
    yield {
      type: "stream_event",
      session_id: "claude-session",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "Hello" },
      },
    };
    yield {
      type: "assistant",
      session_id: "claude-session",
      message: {
        content: [
          { type: "text", text: "Hello" },
          {
            type: "tool_use",
            id: "edit-1",
            name: "Edit",
            input: { file_path: "/tmp/project/a.ts" },
          },
        ],
      },
    };
    yield {
      type: "user",
      session_id: "claude-session",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "edit-1", content: "done" },
        ],
      },
    };
    yield {
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "claude-session",
      duration_ms: 21,
      total_cost_usd: 0.02,
      modelUsage: {
        sonnet: {
          inputTokens: 5,
          cacheReadInputTokens: 2,
          outputTokens: 3,
          costUSD: 0.02,
        },
      },
    };
    prompts.push((await input.next()).value.message.content);
    yield {
      type: "stream_event",
      session_id: "claude-session",
      event: { delta: { text: "Again" } },
    };
    await new Promise(() => undefined);
  });
  const backend = createClaudeSdkBackend({
    loadSdk: async () => ({ query }) as any,
  });
  const handle = await backend.launch(launchInput(events));

  await waitFor(() => events.some((event) => event.type === "usage.updated"));
  handle.input("Continue");
  await waitFor(
    () =>
      prompts.length === 2 &&
      events.some((event) => event.payload?.delta === "Again"),
  );
  assert.deepEqual(prompts, ["Start", "Continue"]);
  assert.equal(
    events.filter((event) => event.type === "runtime.resume").length,
    1,
  );
  assert.equal(
    events.filter(
      (event) =>
        event.type === "output.delta" && event.payload.delta === "Hello",
    ).length,
    1,
    "complete assistant text must not duplicate partial output",
  );
  assert.equal(
    events.find(
      (event) =>
        event.type === "tool.activity" && event.payload.status === "completed",
    )?.payload.id,
    "edit-1",
  );
  assert.deepEqual(
    events.find((event) => event.type === "workspace.changed")?.payload.paths,
    ["/tmp/project/a.ts"],
  );
  assert.deepEqual(
    events.find((event) => event.type === "usage.updated")?.payload,
    {
      inputTokens: 5,
      cachedInputTokens: 2,
      outputTokens: 3,
      estimatedCostUsd: 0.02,
      latencyMs: 21,
      final: true,
    },
  );
  assert.equal(handle.sideEffects, true);
  await handle.cancel();
  assert.deepEqual(await handle.done, { status: "cancelled" });
});

test("Claude SDK backend bridges permission and AskUserQuestion callbacks to typed durable requests", async () => {
  const events: any[] = [];
  const answers: any[] = [];
  const query = fakeQuery(async function* ({ prompt, options }) {
    await prompt[Symbol.asyncIterator]().next();
    answers.push(
      await options.canUseTool(
        "Bash",
        { command: "pnpm test" },
        {
          requestId: "approval-1",
          toolUseID: "tool-1",
          title: "Run tests?",
          signal: new AbortController().signal,
        },
      ),
    );
    answers.push(
      await options.canUseTool(
        "AskUserQuestion",
        {
          questions: [
            {
              question: "Which mode?",
              header: "Mode",
              options: [{ label: "Safe", description: "Use checks" }],
              multiSelect: false,
            },
          ],
        },
        {
          requestId: "question-1",
          toolUseID: "tool-2",
          signal: new AbortController().signal,
        },
      ),
    );
    await new Promise(() => undefined);
  });
  const backend = createClaudeSdkBackend({
    loadSdk: async () => ({ query }) as any,
  });
  const handle = await backend.launch(launchInput(events));

  await waitFor(() =>
    events.some((event) => event.payload?.requestId === "approval-1"),
  );
  handle.answer("approval-1", { behavior: "allow" });
  await waitFor(() =>
    events.some((event) => event.payload?.requestId === "question-1"),
  );
  handle.answer("question-1", { answers: { "Which mode?": "Safe" } });
  await waitFor(() => answers.length === 2);
  assert.deepEqual(answers[0], {
    behavior: "allow",
    updatedInput: { command: "pnpm test" },
  });
  assert.deepEqual(answers[1], {
    behavior: "allow",
    updatedInput: {
      questions: [
        {
          question: "Which mode?",
          header: "Mode",
          options: [{ label: "Safe", description: "Use checks" }],
          multiSelect: false,
        },
      ],
      answers: { "Which mode?": "Safe" },
    },
  });
  assert.equal(
    events.find((event) => event.payload?.requestId === "approval-1")?.payload
      .kind,
    "permission",
  );
  assert.equal(
    events.find((event) => event.payload?.requestId === "question-1")?.payload
      .kind,
    "question",
  );
  await handle.cancel();
});

test("Claude SDK aborts pending permission callbacks once and emits durable cleanup", async () => {
  const events: any[] = [];
  const answers: any[] = [];
  const controller = new AbortController();
  const query = fakeQuery(async function* ({ prompt, options }) {
    await prompt[Symbol.asyncIterator]().next();
    answers.push(
      await options.canUseTool(
        "Bash",
        { command: "pnpm test" },
        {
          requestId: "approval-aborted",
          toolUseID: "tool-aborted",
          signal: controller.signal,
        },
      ),
    );
    await new Promise(() => undefined);
  });
  const backend = createClaudeSdkBackend({
    loadSdk: async () => ({ query }) as any,
  });
  const handle = await backend.launch(launchInput(events));

  await waitFor(() => events.some((event) => event.type === "input.requested"));
  controller.abort();
  await waitFor(() => answers.length === 1);
  assert.deepEqual(answers[0], {
    behavior: "deny",
    message: "Request cancelled",
  });
  assert.deepEqual(
    events
      .filter((event) => event.type === "input.cancelled")
      .map((event) => event.payload),
    [{ requestId: "approval-aborted", reason: "request_aborted" }],
  );
  assert.throws(
    () => handle.answer("approval-aborted", { behavior: "allow" }),
    /pending Claude SDK input request not found/,
  );
  await handle.cancel();
});

test("Claude SDK options preserve only safe environment values and enforce workspace policy", () => {
  const previous = {
    anthropic: process.env.ANTHROPIC_API_KEY,
    aws: process.env.AWS_SECRET_ACCESS_KEY,
    custom: process.env.BNK_ROUTER_AI_KEY,
  };
  process.env.ANTHROPIC_API_KEY = "host-anthropic-secret";
  process.env.AWS_SECRET_ACCESS_KEY = "host-aws-secret";
  process.env.BNK_ROUTER_AI_KEY = "host-router-secret";
  try {
    const hostOnly = claudeSdkOptions(launchInput(), async () => ({
      behavior: "deny",
      message: "not used",
    })) as any;
    assert.equal(hostOnly.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(hostOnly.env.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(hostOnly.env.BNK_ROUTER_AI_KEY, undefined);

    const options = claudeSdkOptions(
      launchInput([], {
        environment: {
          PATH: "/bin",
          ANTHROPIC_API_KEY: "routed-secret",
          BNK_ROUTER_AI_KEY: "routed-key",
          SHOULD_NOT_LEAK: "blocked",
        },
      }),
      async () => ({ behavior: "deny", message: "not used" }),
    ) as any;
    assert.equal(options.env.PATH, "/bin");
    assert.equal(options.env.ANTHROPIC_API_KEY, "routed-secret");
    assert.equal(options.env.BNK_ROUTER_AI_KEY, "routed-key");
    assert.equal(options.env.SHOULD_NOT_LEAK, undefined);
    assert.deepEqual(options.disallowedTools, ["WebFetch", "WebSearch"]);
    assert.deepEqual(options.sandbox.network.allowedDomains, []);
    assert.equal(options.sandbox.network.strictAllowlist, true);
    assert.deepEqual(options.sandbox.filesystem.allowWrite, ["/tmp/project"]);

    const readOnly = claudeSdkOptions(
      launchInput([], {
        workspace: {
          root: "/tmp/project",
          permissionMode: "read-only",
          networkMode: "restricted",
          approvalMode: "never",
        },
      }),
      async () => undefined,
    ) as any;
    assert.equal(readOnly.permissionMode, "plan");
    assert.equal(readOnly.allowDangerouslySkipPermissions, false);
    assert.deepEqual(readOnly.sandbox.filesystem.allowWrite, []);
  } finally {
    if (previous.anthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous.anthropic;
    if (previous.aws === undefined) delete process.env.AWS_SECRET_ACCESS_KEY;
    else process.env.AWS_SECRET_ACCESS_KEY = previous.aws;
    if (previous.custom === undefined) delete process.env.BNK_ROUTER_AI_KEY;
    else process.env.BNK_ROUTER_AI_KEY = previous.custom;
  }
});

test("Claude SDK permits fallback only before query construction accepts the prompt", async () => {
  const missing = createClaudeSdkBackend({
    loadSdk: async () => {
      throw new Error("SDK missing");
    },
  });
  await assert.rejects(
    () => missing.launch(launchInput()),
    (error: any) => error.fallbackEligible === true,
  );

  const constructionFailure = createClaudeSdkBackend({
    loadSdk: async () =>
      ({
        query() {
          throw new Error("query construction failed");
        },
      }) as any,
  });
  await assert.rejects(
    () => constructionFailure.launch(launchInput()),
    (error: any) => error.fallbackEligible === true,
  );

  const beforeOutput = createClaudeSdkBackend({
    loadSdk: async () =>
      ({
        query: fakeQuery(async function* () {
          throw new Error("startup failed");
        }),
      }) as any,
  });
  const early = await beforeOutput.launch(launchInput());
  const earlyDone = await early.done;
  assert.equal(earlyDone.status, "failed");
  assert.equal((earlyDone.error as any).fallbackEligible, false);

  const afterOutput = createClaudeSdkBackend({
    loadSdk: async () =>
      ({
        query: fakeQuery(async function* () {
          yield {
            type: "stream_event",
            session_id: "session",
            event: { delta: { text: "started" } },
          };
          throw new Error("later failed");
        }),
      }) as any,
  });
  const late = await afterOutput.launch(launchInput());
  const lateDone = await late.done;
  assert.equal(lateDone.status, "failed");
  assert.equal((lateDone.error as any).fallbackEligible, false);
});

test("Claude SDK error results fail the runtime without becoming fallback eligible", async () => {
  const events: any[] = [];
  const backend = createClaudeSdkBackend({
    loadSdk: async () =>
      ({
        query: fakeQuery(async function* () {
          yield {
            type: "result",
            subtype: "error_during_execution",
            is_error: true,
            session_id: "session",
            duration_ms: 4,
            total_cost_usd: 0,
            modelUsage: {},
            usage: {},
            errors: ["Authentication failed"],
          };
        }),
      }) as any,
  });
  const handle = await backend.launch(launchInput(events));
  const terminal = await handle.done;
  assert.equal(terminal.status, "failed");
  assert.equal((terminal.error as any).fallbackEligible, false);
  assert.equal(
    events.find((event) => event.type === "run.error")?.payload.message,
    "Authentication failed",
  );
});

test("Claude SDK detect is token-free and reports loader failure", async () => {
  const ready = createClaudeSdkBackend({
    loadSdk: async () => ({ query() {} }) as any,
  });
  assert.equal((await ready.detect()).available, true);
  const missing = createClaudeSdkBackend({
    loadSdk: async () => {
      throw new Error("not installed");
    },
  });
  assert.deepEqual(await missing.detect(), {
    id: "claude-code",
    name: "Claude Agent",
    available: false,
    version: "",
    backend: "sdk",
    degradedReason: "not installed",
    supportsResume: true,
    supportsStructuredEvents: true,
  });
});

test("the agent is told a person is there to answer it", () => {
  const deny = async () => ({ behavior: "deny" as const, message: "not used" });
  const options = claudeSdkOptions(launchInput([]), deny) as any;
  assert.equal(options.systemPrompt.preset, "claude_code");
  // Without this the agent guesses at decisions that were never its to make.
  assert.match(options.systemPrompt.append, /AskUserQuestion/);
  assert.match(options.systemPrompt.append, /Tagged context/);
  // Asking has to survive the round trip, so the question tool is never among the tools a run is denied.
  assert.equal(options.disallowedTools.includes("AskUserQuestion"), false);
});

test("a finished turn says so, because the session stays open for the next message", async () => {
  const events: Array<{ type: string; payload: any }> = [];
  const backend = createClaudeSdkBackend({
    loadSdk: async () => ({
      query: fakeQuery(async function* () {
        yield {
          type: "assistant",
          message: { content: [{ type: "text", text: "the answer" }] },
        };
        yield { type: "result", subtype: "success", result: "ok", usage: {} };
        // The SDK keeps reading the input stream so a follow-up continues this conversation.
        await new Promise(() => {});
      }),
    }),
  });
  const handle = await backend.launch(
    launchInput(events as any) as unknown as ClaudeSdkLaunch,
  );
  await waitFor(() => events.some((event) => event.type === "turn.completed"));
  const types = events.map((event) => event.type);
  // The turn boundary lands after the answer, so a console can tell a finished agent from a working one.
  assert.ok(types.indexOf("turn.completed") > types.indexOf("output.delta"));
  assert.equal(
    events.find((event) => event.type === "turn.completed")?.payload.status,
    "completed",
  );
  // The session itself has not ended: nothing terminal was reported.
  assert.equal(
    await Promise.race([
      handle.done.then(() => "settled"),
      new Promise((resolve) => setTimeout(() => resolve("open"), 50)),
    ]),
    "open",
  );
  await handle.cancel();
});

test("a failed turn settles the session rather than reporting a completed turn", async () => {
  const events: Array<{ type: string; payload: any }> = [];
  const backend = createClaudeSdkBackend({
    loadSdk: async () => ({
      query: fakeQuery(async function* () {
        yield {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          result: "it broke",
        };
      }),
    }),
  });
  const handle = await backend.launch(
    launchInput(events as any) as unknown as ClaudeSdkLaunch,
  );
  assert.equal((await handle.done).status, "failed");
  assert.equal(
    events.some((event) => event.type === "turn.completed"),
    false,
  );
});
