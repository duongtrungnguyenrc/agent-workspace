import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import {
  CodexAppServerLaunchError,
  createCodexAppServerBackend,
  createCodexAppServerRuntimeBackend,
  type CodexAppServerEvent,
  type CodexAppServerInputRequest,
} from "./codex-app-server.ts";

class FixtureChild extends EventEmitter {
  pid = 4242;
  exitCode: number | null = null;
  stdout = new PassThrough();
  stderr = new PassThrough();
  messages: any[] = [];
  killSignals: Array<NodeJS.Signals | undefined> = [];
  ignoreSigterm = false;
  stdin: Writable & { destroyed: boolean; writableEnded: boolean };
  private readonly receive: (message: any, child: FixtureChild) => void;

  constructor(receive: (message: any, child: FixtureChild) => void) {
    super();
    this.receive = receive;
    let buffer = "";
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        buffer += chunk.toString();
        while (buffer.includes("\n")) {
          const index = buffer.indexOf("\n");
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line) {
            const message = JSON.parse(line);
            this.messages.push(message);
            this.receive(message, this);
          }
        }
        callback();
      },
    }) as any;
    queueMicrotask(() => this.emit("spawn"));
  }

  send(message: unknown, split = false) {
    const line = `${JSON.stringify(message)}\n`;
    if (!split) this.stdout.write(line);
    else {
      const midpoint = Math.floor(line.length / 2);
      this.stdout.write(line.slice(0, midpoint));
      this.stdout.write(line.slice(midpoint));
    }
  }

  kill(signal?: NodeJS.Signals) {
    if (this.exitCode !== null) return false;
    this.killSignals.push(signal);
    if (signal === "SIGTERM" && this.ignoreSigterm) return true;
    this.exitCode = signal === "SIGKILL" ? 137 : 0;
    queueMicrotask(() => this.emit("close", this.exitCode, signal || null));
    return true;
  }

  exit(code = 0) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.emit("close", code, null);
  }
}

function fixture(
  handler?: (message: any, child: FixtureChild) => boolean | void,
) {
  let child!: FixtureChild;
  const spawn = () => {
    child = new FixtureChild((message, current) => {
      if (handler?.(message, current)) return;
      if (message.method === "initialize")
        current.send(
          { id: message.id, result: { userAgent: "fixture" } },
          true,
        );
      else if (message.method === "thread/start")
        current.send({
          id: message.id,
          result: { thread: { id: "thread-1" } },
        });
      else if (message.method === "thread/resume")
        current.send({
          id: message.id,
          result: { thread: { id: message.params.threadId } },
        });
      else if (message.method === "turn/start")
        current.send({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress" } },
        });
      else if (message.method === "turn/steer")
        current.send({ id: message.id, result: { turnId: "turn-1" } });
      else if (message.method === "turn/interrupt") {
        current.send({ id: message.id, result: {} });
        current.send({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "interrupted" },
          },
        });
      }
    });
    return child;
  };
  return { spawn, child: () => child };
}

const launchInput = {
  prompt: "Inspect the workspace",
  workspace: {
    root: "/tmp/workspace",
    permissionMode: "workspace-write" as const,
    networkMode: "restricted" as const,
    approvalMode: "on-request" as const,
  },
};

test("the app server is launched against the provider the run was routed to", async () => {
  const runtime = fixture();
  let launched: string[] = [];
  const spawn = (executable: string, args: string[], options: any) => {
    launched = args;
    return (runtime.spawn as any)(executable, args, options);
  };
  const backend = createCodexAppServerBackend({ spawn: spawn as any });
  await backend.launch({
    ...launchInput,
    provider: {
      id: "team.router",
      name: "Team router",
      protocol: "openai-compatible",
      baseUrl: "https://router.test/v1",
      authVar: "ROUTER_API_KEY",
      wireApi: "responses",
    },
  } as any);
  const overrides = launched.filter(
    (value, index) => launched[index - 1] === "--config",
  );
  assert.ok(overrides.includes('model_provider="team_router"'));
  assert.ok(
    overrides.includes(
      'model_providers.team_router.base_url="https://router.test/v1"',
    ),
  );
  assert.ok(
    overrides.includes('model_providers.team_router.env_key="ROUTER_API_KEY"'),
  );
  assert.ok(
    overrides.includes('model_providers.team_router.wire_api="responses"'),
  );
  assert.ok(
    overrides.includes("sandbox_workspace_write.network_access=false"),
    "the sandbox override is kept alongside the provider",
  );
});

test("performs the JSONL handshake, starts a thread and turn, and normalizes events", async () => {
  const runtime = fixture();
  const events: CodexAppServerEvent[] = [];
  const backend = createCodexAppServerBackend({
    spawn: runtime.spawn as any,
    onEvent: (event) => events.push(event),
  });
  const active = await backend.launch(launchInput);
  assert.equal(active.threadId, "thread-1");
  assert.equal(active.turnId, "turn-1");
  assert.deepEqual(
    runtime
      .child()
      .messages.slice(0, 4)
      .map((message) => message.method),
    ["initialize", "initialized", "thread/start", "turn/start"],
  );
  assert.equal(runtime.child().messages[2].params.cwd, "/tmp/workspace");
  assert.equal(runtime.child().messages[2].params.approvalPolicy, "on-request");
  assert.equal(runtime.child().messages[2].params.sandbox, "workspace-write");
  assert.equal(active.canFallback(), false);

  runtime
    .child()
    .send({
      method: "item/agentMessage/delta",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "message-1",
        delta: "hello",
      },
    });
  runtime
    .child()
    .send({
      method: "item/started",
      params: {
        turnId: "turn-1",
        item: {
          id: "cmd-1",
          type: "commandExecution",
          command: "pnpm test",
          status: "inProgress",
        },
      },
    });
  runtime
    .child()
    .send({
      method: "item/completed",
      params: {
        turnId: "turn-1",
        item: {
          id: "patch-1",
          type: "fileChange",
          status: "completed",
          changes: [{ path: "src/a.ts", kind: "update" }],
        },
      },
    });
  runtime
    .child()
    .send({
      method: "thread/tokenUsage/updated",
      params: {
        tokenUsage: {
          last: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 3 },
        },
      },
    });
  runtime
    .child()
    .send({
      method: "turn/completed",
      params: { turn: { id: "turn-1", status: "completed" } },
    });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(
    events.find((event) => event.type === "output.delta")?.payload.delta,
    "hello",
  );
  assert.equal(
    events.filter((event) => event.type === "tool.activity").length,
    2,
  );
  assert.deepEqual(
    events.find((event) => event.type === "workspace.changed")?.payload.paths,
    ["src/a.ts"],
  );
  assert.equal(
    events.filter((event) => event.type === "usage.updated").at(-1)?.payload
      .final,
    true,
  );
  assert.equal(
    events.find((event) => event.type === "runtime.terminal")?.payload.status,
    "completed",
  );
});

test("correlates approvals and structured user input responses", async () => {
  const runtime = fixture();
  const requests: CodexAppServerInputRequest[] = [];
  const backend = createCodexAppServerBackend({
    spawn: runtime.spawn as any,
    onInputRequest: (request) => requests.push(request),
  });
  const active = await backend.launch(launchInput);

  runtime
    .child()
    .send({
      id: 90,
      method: "item/commandExecution/requestApproval",
      params: {
        itemId: "cmd-1",
        command: "git status",
        reason: "Inspect changes",
      },
    });
  runtime.child().send({
    id: 91,
    method: "item/tool/requestUserInput",
    params: {
      questions: [
        {
          id: "branch",
          header: "Branch",
          question: "Which branch?",
          isSecret: false,
          isOther: true,
          options: [{ label: "main" }],
        },
        {
          id: "token",
          header: "Token",
          question: "Enter token",
          isSecret: true,
          isOther: false,
          options: null,
        },
      ],
    },
  });
  runtime
    .child()
    .send({
      id: 93,
      method: "item/permissions/requestApproval",
      params: {
        reason: "Allow network",
        permissions: { network: { enabled: true } },
      },
    });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(requests[0].kind, "command-approval");
  assert.equal(requests[1].kind, "user-input");
  assert.equal(requests[1].sensitive, true);
  assert.equal(requests[1].questions?.length, 2);
  await active.answer(requests[0].requestId, { decision: "accept" });
  await active.answer(requests[1].requestId, {
    answers: { branch: "main", token: ["secret"] },
  });
  await active.answer(requests[2].requestId, { decision: "acceptForSession" });

  assert.deepEqual(
    runtime.child().messages.find((message) => message.id === 90),
    { id: 90, result: { decision: "accept" } },
  );
  assert.deepEqual(
    runtime.child().messages.find((message) => message.id === 91),
    {
      id: 91,
      result: {
        answers: {
          branch: { answers: ["main"] },
          token: { answers: ["secret"] },
        },
      },
    },
  );
  assert.deepEqual(
    runtime.child().messages.find((message) => message.id === 93),
    {
      id: 93,
      result: { permissions: { network: { enabled: true } }, scope: "session" },
    },
  );
});

test("resumes threads, steers active turns, and interrupts before cleanup", async () => {
  const runtime = fixture();
  const backend = createCodexAppServerBackend({
    spawn: runtime.spawn as any,
    killAfterMs: 20,
  });
  const active = await backend.launch({
    ...launchInput,
    resumeId: "thread-existing",
  });
  assert.equal(active.threadId, "thread-existing");
  assert.equal(
    runtime
      .child()
      .messages.some((message) => message.method === "thread/resume"),
    true,
  );
  await active.input("Additional context");
  await active.close();
  assert.equal(
    runtime.child().messages.some((message) => message.method === "turn/steer"),
    true,
  );
  assert.equal(
    runtime
      .child()
      .messages.some((message) => message.method === "turn/interrupt"),
    true,
  );
});

test("reports fallback eligibility only before a turn can start", async () => {
  let sawThread = false;
  const runtime = fixture((message, child) => {
    if (message.method === "thread/start") {
      sawThread = true;
      child.send({
        id: message.id,
        error: { code: -32000, message: "thread unavailable" },
      });
      return true;
    }
  });
  const backend = createCodexAppServerBackend({ spawn: runtime.spawn as any });
  await assert.rejects(
    backend.launch(launchInput),
    (error: any) =>
      error instanceof CodexAppServerLaunchError &&
      error.fallbackEligible &&
      /thread unavailable/.test(error.message),
  );
  assert.equal(sawThread, true);
  assert.equal(
    runtime.child().messages.some((message) => message.method === "turn/start"),
    false,
  );
});

test("does not allow fallback after turn/start is sent without a response", async () => {
  const runtime = fixture((message) => message.method === "turn/start");
  const backend = createCodexAppServerBackend({
    spawn: runtime.spawn as any,
    requestTimeoutMs: 10,
    killAfterMs: 5,
  });
  await assert.rejects(
    backend.launch(launchInput),
    (error: any) =>
      error instanceof CodexAppServerLaunchError &&
      !error.fallbackEligible &&
      /turn\/start/.test(error.message),
  );
});

test("uses bounded forced cleanup when startup termination is ignored", async () => {
  const runtime = fixture((message, child) => {
    if (message.method !== "thread/start") return false;
    child.ignoreSigterm = true;
    child.send({
      id: message.id,
      error: { code: -32000, message: "thread unavailable" },
    });
    return true;
  });
  const backend = createCodexAppServerBackend({
    spawn: runtime.spawn as any,
    killAfterMs: 5,
  });
  await assert.rejects(backend.launch(launchInput), /thread unavailable/);
  assert.deepEqual(runtime.child().killSignals, ["SIGTERM", "SIGKILL"]);
});

test("bounded cancellation kills an unresponsive process and resolves done", async () => {
  const runtime = fixture((message, child) => {
    if (message.method !== "turn/interrupt") return false;
    child.send({ id: message.id, result: {} });
    child.ignoreSigterm = true;
    return true;
  });
  const backend = createCodexAppServerBackend({
    spawn: runtime.spawn as any,
    killAfterMs: 5,
  });
  const active = await backend.launch(launchInput);
  await active.cancel();
  assert.deepEqual(await active.done, { status: "cancelled" });
  assert.deepEqual(runtime.child().killSignals, ["SIGTERM", "SIGKILL"]);
});

test("treats unexpected clean process exit as failure", async () => {
  const runtime = fixture();
  const backend = createCodexAppServerBackend({ spawn: runtime.spawn as any });
  const active = await backend.launch(launchInput);
  runtime.child().exit(0);
  const terminal = await active.done;
  assert.equal(terminal.status, "failed");
  assert.match(terminal.error?.message || "", /exited/);
});

test("fails and terminates the runtime after malformed JSON", async () => {
  const runtime = fixture();
  const events: CodexAppServerEvent[] = [];
  const backend = createCodexAppServerBackend({
    spawn: runtime.spawn as any,
    killAfterMs: 5,
    onEvent: (event) => events.push(event),
  });
  const active = await backend.launch(launchInput);
  runtime.child().stdout.write("not-json\n");
  const terminal = await active.done;
  assert.equal(terminal.status, "failed");
  assert.match(terminal.error?.message || "", /invalid JSON/);
  assert.equal(
    events.some(
      (event) =>
        event.type === "run.error" &&
        event.payload.code === "runtime_protocol_error",
    ),
    true,
  );
});

test("fails closed when restricted network cannot be enforced in full-workspace mode", async () => {
  let spawned = false;
  const backend = createCodexAppServerBackend({
    spawn: (() => {
      spawned = true;
      throw new Error("should not spawn");
    }) as any,
  });
  await assert.rejects(
    backend.launch({
      ...launchInput,
      workspace: {
        ...launchInput.workspace,
        permissionMode: "full-workspace",
        networkMode: "restricted",
      },
    }),
    (error: any) =>
      error instanceof CodexAppServerLaunchError &&
      !error.fallbackEligible &&
      /cannot enforce restricted network/.test(error.message),
  );
  assert.equal(spawned, false);
});

test("shared runtime backend adapter exposes lifecycle and input events", async () => {
  const runtime = fixture();
  const events: any[] = [];
  const backend = createCodexAppServerRuntimeBackend({
    spawn: runtime.spawn as any,
  });
  const handle = await backend.launch({
    ...launchInput,
    sessionId: "session-1",
    environment: {},
    killAfterMs: 20,
    emit: (event) => {
      events.push(event);
    },
  });
  runtime
    .child()
    .send({
      id: 92,
      method: "item/fileChange/requestApproval",
      params: { reason: "Apply patch" },
    });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend.id, "codex");
  assert.equal(backend.backend, "app-server");
  assert.equal(handle.processId, 4242);
  assert.equal(
    events.find((event) => event.type === "input.requested")?.payload.kind,
    "file-change-approval",
  );
  assert.equal(handle.hasSideEffects?.(), false);
  await handle.cancel();
  assert.deepEqual(await handle.done, {
    status: "cancelled",
    error: undefined,
  });
});

test("detects App Server without making a provider request", () => {
  const calls: string[][] = [];
  const backend = createCodexAppServerBackend({
    probe: (_executable, args) => {
      calls.push(args);
      return {
        status: 0,
        stdout: args[0] === "--version" ? "codex-cli fixture" : "help",
      };
    },
  });
  assert.deepEqual(backend.detect(), {
    available: true,
    executable: "codex",
    version: "codex-cli fixture",
    backend: "app-server",
  });
  assert.deepEqual(calls, [["app-server", "--help"], ["--version"]]);
});
