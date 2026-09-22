import { randomUUID } from "node:crypto";
import { registerSensitiveValue, redactSensitiveValue } from "../security.ts";

type GatewayRuntimeEvent = { type: string; payload: any };

export type ClaudeSdkInputResponse =
  | string
  | {
      behavior?: "allow" | "deny";
      action?: "allow" | "deny";
      message?: string;
      response?: string;
      answers?: Record<string, string | string[]>;
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: unknown[];
    };

export type ClaudeSdkLaunch = {
  sessionId: string;
  prompt: string;
  model?: string;
  resumeId?: string;
  environment?: Record<string, string>;
  workspace: {
    root: string;
    permissionMode: "read-only" | "workspace-write" | "full-workspace";
    networkMode: "restricted" | "enabled";
    approvalMode: "untrusted" | "on-failure" | "on-request" | "never";
    reasoningEffort?: "low" | "medium" | "high";
    webSearch?: boolean;
  };
  emit(event: GatewayRuntimeEvent): void;
};

type ClaudeQuery = AsyncIterable<any> & {
  interrupt(): Promise<unknown>;
  close(): void;
};

type ClaudeSdkModule = {
  query(input: {
    prompt: AsyncIterable<any>;
    options: Record<string, unknown>;
  }): ClaudeQuery;
};

type PendingRequest = {
  kind: "permission" | "question";
  input: Record<string, any>;
  settle(value: ClaudeSdkInputResponse): void;
};

const HOST_ENV = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TERM",
  "COLORTERM",
  "CLAUDE_CONFIG_DIR",
  "XDG_CONFIG_HOME",
]);
const PROVIDER_ENV = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "ANTHROPIC_AWS_WORKSPACE_ID",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_PROFILE",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "CLOUD_ML_REGION",
  "ANTHROPIC_VERTEX_PROJECT_ID",
]);
const CREDENTIAL_ENV =
  /(?:^|_)(?:(?:API|AI)_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET(?:_ACCESS)?_KEY|CREDENTIALS)$/;
const WRITE_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);

/**
 * A run started from Vibe Kanban is not headless: whoever typed the message is sitting in front of the console, and
 * the gateway already carries a question back to them and the answer back to the agent. Without being told that, the
 * agent guesses at decisions that were never its to make, so the standing instruction is that it may simply ask.
 */
const ASK_THE_PERSON = [
  "You are running inside Vibe Kanban's agent console. The person who wrote this message is present and can answer you.",
  "When a decision is genuinely theirs — an ambiguous requirement, a choice between approaches with real trade-offs, a missing fact you cannot find in the repository — use the AskUserQuestion tool instead of guessing, and keep working on everything that does not depend on the answer.",
  "Do not ask about things you can settle yourself from the code, the ticket, or a sensible default. One round of questions is better than several.",
  'The composer expands tags a person writes: /skill:<name> and /workflow:<name> arrive as the document itself, $ticket:<id> as the ticket, and a tagged file as a path to read. Treat anything under "Tagged context" as part of the request.',
].join("\n");

function safeEnvironment(input: Record<string, string> = {}) {
  const output: Record<string, string> = {};
  for (const key of HOST_ENV) {
    const value = process.env[key];
    if (value) output[key] = value;
  }
  for (const [key, value] of Object.entries(input)) {
    if (
      !value ||
      (!HOST_ENV.has(key) &&
        !PROVIDER_ENV.has(key) &&
        !CREDENTIAL_ENV.test(key))
    )
      continue;
    output[key] = value;
    if (CREDENTIAL_ENV.test(key)) registerSensitiveValue(value);
  }
  return {
    ...output,
    CLAUDE_AGENT_SDK_CLIENT_APP: "vibe-kanban",
    VIBE_KANBAN_RUNTIME: "1",
    NO_COLOR: "1",
  };
}

function permissionMode(workspace: ClaudeSdkLaunch["workspace"]) {
  if (
    workspace.permissionMode === "read-only" ||
    workspace.approvalMode === "untrusted"
  )
    return "plan";
  if (workspace.approvalMode === "never") return "bypassPermissions";
  return "default";
}

export function claudeSdkOptions(
  input: ClaudeSdkLaunch,
  canUseTool: (...args: any[]) => Promise<any>,
) {
  const mode = permissionMode(input.workspace);
  const restrictedNetwork = input.workspace.networkMode === "restricted";
  const sandboxRequired =
    restrictedNetwork || input.workspace.permissionMode !== "full-workspace";
  const sandbox: Record<string, unknown> = {
    enabled: sandboxRequired,
    failIfUnavailable: sandboxRequired,
    autoAllowBashIfSandboxed:
      input.workspace.approvalMode === "never" &&
      input.workspace.permissionMode !== "read-only",
  };
  if (input.workspace.permissionMode === "full-workspace")
    sandbox.filesystem = { disabled: true };
  else
    sandbox.filesystem = {
      allowRead: [input.workspace.root],
      allowWrite:
        input.workspace.permissionMode === "read-only"
          ? []
          : [input.workspace.root],
    };
  if (restrictedNetwork)
    sandbox.network = {
      allowedDomains: [],
      strictAllowlist: true,
      allowLocalBinding: false,
      allowAllUnixSockets: false,
    };

  // The web tools follow the same rule as the sandbox: reachable only when the run is allowed out, and only when asked for.
  const searchAllowed =
    Boolean(input.workspace.webSearch) && !restrictedNetwork;
  const effort = ["low", "medium", "high"].includes(
    String(input.workspace.reasoningEffort),
  )
    ? input.workspace.reasoningEffort
    : "medium";

  return {
    cwd: input.workspace.root,
    model: input.model,
    resume: input.resumeId,
    env: safeEnvironment(input.environment),
    includePartialMessages: true,
    persistSession: true,
    permissionMode: mode,
    permissionPrompts: "host",
    systemPrompt: {
      type: "preset" as const,
      preset: "claude_code" as const,
      append: ASK_THE_PERSON,
      snapshot: true,
    },
    canUseTool,
    effort,
    allowDangerouslySkipPermissions: mode === "bypassPermissions",
    disallowedTools: searchAllowed ? [] : ["WebFetch", "WebSearch"],
    sandbox,
  };
}

class AsyncInputQueue implements AsyncIterable<any> {
  private values: any[] = [];
  private waiters: Array<(value: IteratorResult<any>) => void> = [];
  private closed = false;

  push(value: string) {
    if (this.closed) throw new Error("Claude SDK input stream is closed");
    const message = {
      type: "user",
      message: { role: "user", content: value },
      parent_tool_use_id: null,
    };
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: message, done: false });
    else this.values.push(message);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0))
      waiter({ value: undefined, done: true });
  }

  [Symbol.asyncIterator]() {
    return {
      next: (): Promise<IteratorResult<any>> => {
        if (this.values.length)
          return Promise.resolve({ value: this.values.shift(), done: false });
        if (this.closed)
          return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

function summary(value: unknown) {
  const safe = redactSensitiveValue(value);
  const text = typeof safe === "string" ? safe : JSON.stringify(safe ?? {});
  return text.slice(0, 8192);
}

/** The full arguments or result behind a step, so expanding it shows what the tool was actually given. */
function detail(value: unknown) {
  const safe = redactSensitiveValue(value);
  if (safe === undefined || safe === null || safe === "") return "";
  const text = typeof safe === "string" ? safe : JSON.stringify(safe, null, 2);
  return text.slice(0, 16_384);
}

function usage(message: any) {
  const models = Object.values(message.modelUsage || {}) as any[];
  if (models.length)
    return {
      inputTokens: models.reduce(
        (total, item) => total + Number(item.inputTokens || 0),
        0,
      ),
      cachedInputTokens: models.reduce(
        (total, item) => total + Number(item.cacheReadInputTokens || 0),
        0,
      ),
      outputTokens: models.reduce(
        (total, item) => total + Number(item.outputTokens || 0),
        0,
      ),
      estimatedCostUsd: Number(
        message.total_cost_usd ||
          models.reduce((total, item) => total + Number(item.costUSD || 0), 0),
      ),
      latencyMs: Number(message.duration_ms || 0),
      final: true,
    };
  return {
    inputTokens: Number(message.usage?.input_tokens || 0),
    cachedInputTokens: Number(message.usage?.cache_read_input_tokens || 0),
    outputTokens: Number(message.usage?.output_tokens || 0),
    estimatedCostUsd: Number(message.total_cost_usd || 0),
    latencyMs: Number(message.duration_ms || 0),
    final: true,
  };
}

function questionPrompt(input: Record<string, any>) {
  const questions = Array.isArray(input.questions) ? input.questions : [];
  return (
    questions
      .map((item: any) =>
        String(item.question || item.header || "Claude requires input"),
      )
      .join("\n") || "Claude requires input"
  );
}

function permissionPrompt(
  toolName: string,
  input: Record<string, unknown>,
  detail: Record<string, any>,
) {
  return String(
    detail.title ||
      detail.description ||
      `Claude wants to use ${toolName}: ${summary(input)}`,
  );
}

function permissionAnswer(
  response: ClaudeSdkInputResponse,
  input: Record<string, any>,
) {
  const normalized = typeof response === "string" ? response.trim() : response;
  if (typeof normalized === "string") {
    if (/^(allow|approve|approved|yes|y)$/i.test(normalized))
      return { behavior: "allow", updatedInput: input };
    return {
      behavior: "deny",
      message: normalized || "User denied this action",
    };
  }
  const behavior = normalized.behavior || normalized.action || "deny";
  if (behavior === "allow")
    return {
      behavior: "allow",
      updatedInput: normalized.updatedInput || input,
      ...(normalized.updatedPermissions
        ? { updatedPermissions: normalized.updatedPermissions }
        : {}),
    };
  return {
    behavior: "deny",
    message:
      normalized.message || normalized.response || "User denied this action",
  };
}

function questionAnswer(
  response: ClaudeSdkInputResponse,
  input: Record<string, any>,
) {
  if (typeof response === "string")
    return {
      behavior: "allow",
      updatedInput: { questions: input.questions || [], response },
    };
  if ((response.behavior || response.action) === "deny")
    return {
      behavior: "deny",
      message: response.message || "User declined to answer",
    };
  return {
    behavior: "allow",
    updatedInput: response.updatedInput || {
      questions: input.questions || [],
      ...(response.answers ? { answers: response.answers } : {}),
      ...(response.response ? { response: response.response } : {}),
    },
  };
}

function changedPaths(toolName: string, input: Record<string, any>) {
  if (!WRITE_TOOLS.has(toolName)) return [];
  return [input.file_path, input.path, input.notebook_path].filter(
    (item): item is string => typeof item === "string",
  );
}

export function createClaudeSdkBackend(
  options: { loadSdk?: () => Promise<ClaudeSdkModule> } = {},
) {
  const loadSdk =
    options.loadSdk ||
    (async () =>
      import("@anthropic-ai/claude-agent-sdk") as Promise<ClaudeSdkModule>);
  return {
    id: "claude-code" as const,
    name: "Claude Agent",
    backend: "sdk" as const,
    async detect() {
      try {
        const sdk = await loadSdk();
        return {
          id: "claude-code" as const,
          name: "Claude Agent",
          available: typeof sdk.query === "function",
          version: "agent-sdk",
          backend: "sdk",
          supportsResume: true,
          supportsStructuredEvents: true,
        };
      } catch (error) {
        return {
          id: "claude-code" as const,
          name: "Claude Agent",
          available: false,
          version: "",
          backend: "sdk",
          degradedReason:
            error instanceof Error ? error.message : String(error),
          supportsResume: true,
          supportsStructuredEvents: true,
        };
      }
    },
    async launch(input: ClaudeSdkLaunch) {
      const queue = new AsyncInputQueue();
      const pending = new Map<string, PendingRequest>();
      const abortController = new AbortController();
      let query: ClaudeQuery | undefined;
      let stopped = false;
      let settled = false;
      let sideEffects = false;
      let lastResumeId = input.resumeId;
      let resolveDone!: (value: {
        status: "completed" | "failed" | "cancelled";
        error?: Error;
      }) => void;
      const done = new Promise<{
        status: "completed" | "failed" | "cancelled";
        error?: Error;
      }>((resolve) => {
        resolveDone = resolve;
      });
      const settle = (value: {
        status: "completed" | "failed" | "cancelled";
        error?: Error;
      }) => {
        if (settled) return;
        settled = true;
        resolveDone(value);
      };
      const emit = (type: string, payload: any) => {
        input.emit({ type, payload });
      };
      const rejectPending = (message: string) => {
        for (const request of pending.values())
          request.settle({ behavior: "deny", message });
        pending.clear();
      };
      const canUseTool = async (
        toolName: string,
        toolInput: Record<string, any>,
        detail: Record<string, any>,
      ) => {
        if (
          input.workspace.permissionMode === "read-only" &&
          (WRITE_TOOLS.has(toolName) || toolName === "Bash")
        ) {
          return {
            behavior: "deny",
            message: "This Vibe Kanban session is read-only",
          };
        }
        const requestId = String(
          detail.requestId || detail.toolUseID || randomUUID(),
        );
        const kind = toolName === "AskUserQuestion" ? "question" : "permission";
        const response = await new Promise<ClaudeSdkInputResponse>(
          (resolve) => {
            let resolved = false;
            const settle = (value: ClaudeSdkInputResponse) => {
              if (resolved) return;
              resolved = true;
              detail.signal?.removeEventListener("abort", onAbort);
              resolve(value);
            };
            const onAbort = () => {
              emit("input.cancelled", { requestId, reason: "request_aborted" });
              settle({ behavior: "deny", message: "Request cancelled" });
            };
            pending.set(requestId, { kind, input: toolInput, settle });
            const metadata =
              kind === "question"
                ? {
                    kind,
                    questions: redactSensitiveValue(
                      (toolInput.questions || []).map(
                        (question: any, index: number) => ({
                          ...question,
                          id: question.id || question.question || String(index),
                        }),
                      ),
                    ),
                  }
                : {
                    kind,
                    toolName,
                    toolUseId: detail.toolUseID,
                    inputSummary: summary(toolInput),
                    suggestions: redactSensitiveValue(detail.suggestions || []),
                  };
            emit("input.requested", {
              requestId,
              prompt:
                kind === "question"
                  ? questionPrompt(toolInput)
                  : permissionPrompt(toolName, toolInput, detail),
              sensitive: false,
              kind,
              metadata,
            });
            if (detail.signal?.aborted) onAbort();
            else
              detail.signal?.addEventListener("abort", onAbort, { once: true });
          },
        );
        pending.delete(requestId);
        return kind === "question"
          ? questionAnswer(response, toolInput)
          : permissionAnswer(response, toolInput);
      };

      let sdk: ClaudeSdkModule;
      try {
        sdk = await loadSdk();
        queue.push(input.prompt);
        query = sdk.query({
          prompt: queue,
          options: { ...claudeSdkOptions(input, canUseTool), abortController },
        });
      } catch (error) {
        const failure =
          error instanceof Error ? error : new Error(String(error));
        Object.assign(failure, { fallbackEligible: true });
        throw failure;
      }

      void (async () => {
        let partialTextSeen = false;
        try {
          for await (const message of query!) {
            if (message.session_id && message.session_id !== lastResumeId) {
              lastResumeId = message.session_id;
              emit("runtime.resume", { resumeId: message.session_id });
            }
            if (message.type === "stream_event") {
              const delta = message.event?.delta;
              if (typeof delta?.text === "string") {
                partialTextSeen = true;
                emit("output.delta", { channel: "answer", delta: delta.text });
              } else if (typeof delta?.thinking === "string")
                emit("output.delta", {
                  channel: "reasoning",
                  delta: delta.thinking,
                });
              continue;
            }
            if (message.type === "assistant") {
              if (message.error)
                emit("run.error", {
                  code: "runtime_failed",
                  message: String(message.error),
                  retryable: [
                    "rate_limit",
                    "overloaded",
                    "server_error",
                  ].includes(message.error),
                });
              for (const block of message.message?.content || []) {
                if (block.type === "text" && !partialTextSeen && block.text)
                  emit("output.delta", {
                    channel: "answer",
                    delta: block.text,
                  });
                if (
                  block.type === "thinking" &&
                  !partialTextSeen &&
                  block.thinking
                )
                  emit("output.delta", {
                    channel: "reasoning",
                    delta: block.thinking,
                  });
                if (block.type === "tool_use") {
                  sideEffects = true;
                  const todos =
                    block.name === "TodoWrite"
                      ? (block.input?.todos as any[]) || []
                      : [];
                  if (todos.length)
                    emit("plan.updated", {
                      steps: todos.map((todo: any) => ({
                        text: String(todo.activeForm || todo.content || ""),
                        status: String(todo.status || "pending"),
                      })),
                    });
                  else
                    emit("tool.activity", {
                      id: block.id,
                      name: block.name,
                      status: "running",
                      summary: summary(block.input),
                      detail: detail(block.input),
                    });
                  const paths = changedPaths(block.name, block.input || {});
                  if (paths.length) emit("workspace.changed", { paths });
                }
              }
              continue;
            }
            if (message.type === "user") {
              for (const block of Array.isArray(message.message?.content)
                ? message.message.content
                : []) {
                if (block.type !== "tool_result" || !block.tool_use_id)
                  continue;
                emit("tool.activity", {
                  id: block.tool_use_id,
                  name: "claude-tool",
                  status: block.is_error ? "failed" : "completed",
                  summary: summary(block.content),
                  detail: detail(block.content),
                });
              }
              continue;
            }
            if (
              message.type === "system" &&
              message.subtype === "permission_denied"
            ) {
              emit("tool.activity", {
                id: message.tool_use_id,
                name: message.tool_name,
                status: "failed",
                summary:
                  message.message ||
                  message.decision_reason ||
                  "Permission denied",
              });
              continue;
            }
            if (message.type === "result") {
              emit("usage.updated", usage(message));
              if (message.subtype !== "success" || message.is_error) {
                const detail =
                  (message.errors || []).join("\n") ||
                  message.result ||
                  message.subtype;
                emit("run.error", {
                  code: "runtime_failed",
                  message: detail,
                  retryable: false,
                });
                const failure = Object.assign(new Error(detail), {
                  fallbackEligible: false,
                });
                settle({ status: "failed", error: failure });
                queue.close();
                try {
                  query?.close();
                } catch {}
                return;
              }
              partialTextSeen = false;
              /**
               * The turn is over, but the session is not: the input stream stays open so the next message continues
               * the same conversation rather than starting a new run. Nothing else would say so, and a console with
               * no way to tell the two apart keeps showing a Stop button and a blinking cursor for an agent that
               * finished answering.
               */
              emit("turn.completed", { status: "completed" });
            }
          }
          settle({ status: stopped ? "cancelled" : "completed" });
        } catch (error) {
          const failure =
            error instanceof Error ? error : new Error(String(error));
          if (!stopped)
            emit("run.error", {
              code: "runtime_failed",
              message: failure.message,
              retryable: false,
            });
          Object.assign(failure, { fallbackEligible: false });
          settle({ status: stopped ? "cancelled" : "failed", error: failure });
        } finally {
          queue.close();
          rejectPending("Runtime closed before the request was answered");
        }
      })();

      const cancel = async () => {
        if (settled) return;
        stopped = true;
        rejectPending("Runtime cancelled");
        queue.close();
        try {
          await query?.interrupt();
        } catch {}
        abortController.abort();
        try {
          query?.close();
        } catch {}
        settle({ status: "cancelled" });
      };

      return {
        backend: "sdk" as const,
        input(value: string) {
          queue.push(value);
        },
        answer(requestId: string, response: ClaudeSdkInputResponse) {
          const request = pending.get(requestId);
          if (!request)
            throw new Error("pending Claude SDK input request not found");
          request.settle(response);
        },
        cancel,
        close: cancel,
        done,
        get sideEffects() {
          return sideEffects;
        },
        hasSideEffects() {
          return sideEffects;
        },
      };
    },
  };
}
