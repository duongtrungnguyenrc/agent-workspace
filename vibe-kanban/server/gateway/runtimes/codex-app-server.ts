import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { codexBehaviourArgs, codexProviderArgs } from "./adapters.ts";
import type {
  RuntimeBackend,
  RuntimeBackendLaunch,
  RuntimeInputResponse,
  RuntimeProvider,
} from "./types.ts";

export type CodexAppServerEvent = {
  type:
    | "runtime.resume"
    | "output.delta"
    | "tool.activity"
    | "plan.updated"
    | "workspace.changed"
    | "usage.updated"
    | "run.error"
    | "runtime.terminal";
  payload: Record<string, unknown>;
};

export type CodexApprovalDecision =
  "accept" | "acceptForSession" | "decline" | "cancel";

export type CodexAppServerInputRequest = {
  requestId: string;
  kind:
    | "command-approval"
    | "file-change-approval"
    | "permissions-approval"
    | "user-input";
  prompt: string;
  sensitive: boolean;
  options?: string[];
  questions?: Array<{
    id: string;
    header: string;
    question: string;
    sensitive: boolean;
    options: string[];
    allowOther: boolean;
  }>;
  raw: Record<string, unknown>;
};

export type CodexAppServerAnswer =
  | { decision: CodexApprovalDecision }
  | { answers: Record<string, string | string[]> }
  | { result: Record<string, unknown> };

export type CodexAppServerLaunch = {
  prompt: string;
  workspace: {
    root: string;
    permissionMode: "read-only" | "workspace-write" | "full-workspace";
    networkMode: "restricted" | "enabled";
    approvalMode: "untrusted" | "on-request" | "never";
    reasoningEffort?: "low" | "medium" | "high";
    webSearch?: boolean;
  };
  model?: string;
  resumeId?: string;
  environment?: Record<string, string>;
  provider?: RuntimeProvider;
};

type ChildLike = {
  pid?: number;
  exitCode: number | null;
  stdin: {
    write(value: string): boolean;
    end(): void;
    destroyed?: boolean;
    writableEnded?: boolean;
  };
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  once(
    event: "spawn" | "error" | "close",
    listener: (...args: any[]) => void,
  ): unknown;
  kill(signal?: NodeJS.Signals): boolean;
};

type Spawn = (
  executable: string,
  args: string[],
  options: Record<string, unknown>,
) => ChildLike;
type Probe = (
  executable: string,
  args: string[],
  options: Record<string, unknown>,
) => {
  status: number | null;
  error?: Error;
  stdout?: unknown;
  stderr?: unknown;
};

export type ActiveCodexAppServer = {
  readonly pid?: number;
  readonly threadId: string;
  readonly turnId: string;
  readonly done: Promise<{
    status: "completed" | "failed" | "cancelled";
    error?: Error;
  }>;
  canFallback(): boolean;
  hasSideEffects(): boolean;
  answer(
    requestId: string,
    answer: CodexAppServerAnswer | string,
  ): Promise<void>;
  input(value: string): Promise<void>;
  interrupt(): Promise<void>;
  cancel(): Promise<void>;
  close(): Promise<void>;
};

export type CodexAppServerBackend = {
  detect(environment?: Record<string, string>): {
    available: boolean;
    executable: string;
    version: string;
    backend: "app-server";
  };
  launch(input: CodexAppServerLaunch): Promise<ActiveCodexAppServer>;
};

export type CodexRuntimeBackendLaunch = CodexAppServerLaunch & {
  emit(
    event:
      | CodexAppServerEvent
      | { type: "input.requested"; payload: CodexAppServerInputRequest },
  ): void;
  killAfterMs?: number;
};

type PendingRequest = {
  resolve(value: any): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
};

type ServerRequest = {
  id: string | number;
  method: string;
  params?: Record<string, any>;
};

export class CodexAppServerLaunchError extends Error {
  readonly fallbackEligible: boolean;

  constructor(message: string, fallbackEligible: boolean, cause?: unknown) {
    super(message, { cause });
    this.name = "CodexAppServerLaunchError";
    this.fallbackEligible = fallbackEligible;
  }
}

const APPROVAL_METHODS = new Map([
  ["item/commandExecution/requestApproval", "command-approval"],
  ["item/fileChange/requestApproval", "file-change-approval"],
  ["item/permissions/requestApproval", "permissions-approval"],
] as const);

function errorMessage(value: any, fallback: string) {
  return String(
    value?.message ||
      value?.error?.message ||
      value?.additionalDetails ||
      fallback,
  );
}

function toolSummary(item: any) {
  if (item.type === "commandExecution")
    return String(
      item.command || item.aggregatedOutput || "Command execution",
    ).slice(0, 8192);
  if (item.type === "fileChange")
    return (item.changes || [])
      .map((change: any) => `${change.kind || "update"}: ${change.path}`)
      .join("\n")
      .slice(0, 8192);
  if (item.type === "mcpToolCall")
    return `${item.server || "mcp"}/${item.tool || "tool"}`;
  if (item.type === "dynamicToolCall")
    return `${item.namespace ? `${item.namespace}/` : ""}${item.tool || "tool"}`;
  if (item.type === "collabAgentToolCall")
    return String(item.tool || "collaboration");
  return String(item.type || "codex");
}

/**
 * What the step did, beyond its one-line summary: the output a command printed, the arguments a tool was called with.
 * The summary answers "what ran", this answers "what happened", which is the part worth expanding.
 */
function toolDetail(item: any) {
  if (item.type === "commandExecution")
    return String(item.aggregatedOutput || item.output || "").slice(0, 16_384);
  if (item.type === "fileChange")
    return (item.changes || [])
      .map((change: any) => `${change.kind || "update"}: ${change.path}`)
      .join("\n")
      .slice(0, 16_384);
  const detail = {
    arguments: item.arguments ?? item.input ?? item.parameters,
    result: item.result ?? item.output ?? item.content,
  };
  if (detail.arguments === undefined && detail.result === undefined) return "";
  return JSON.stringify(detail, null, 2).slice(0, 16_384);
}

/** A file change carries its own patch when the runtime reports one, so the approval and the step can show a real diff. */
function toolPatch(item: any) {
  if (item.type !== "fileChange") return "";
  return (item.changes || [])
    .map((change: any) =>
      String(change.diff || change.unifiedDiff || change.patch || ""),
    )
    .filter(Boolean)
    .join("\n")
    .slice(0, 131_072);
}

/** A plan the agent keeps for itself is worth showing as a checklist rather than as one more tool call. */
function planSteps(item: any) {
  if (!/todo|plan/i.test(String(item?.type || ""))) return [];
  const raw = item.items || item.todos || item.steps || item.plan || [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry: any) => ({
      text: String(
        entry?.text || entry?.content || entry?.step || entry || "",
      ).slice(0, 400),
      status: String(
        entry?.status || (entry?.completed ? "completed" : "pending"),
      ),
    }))
    .filter((entry: { text: string }) => entry.text);
}

function toolStatus(item: any, completed: boolean) {
  if (!completed) return "running";
  if (
    ["failed", "declined"].includes(item.status) ||
    item.success === false ||
    item.error
  )
    return "failed";
  return "completed";
}

function questionPrompt(questions: any[]) {
  return questions
    .map((question, index) => {
      const options = Array.isArray(question.options)
        ? question.options
            .map((option: any) => option.label || option.value)
            .filter(Boolean)
        : [];
      return `${index + 1}. ${question.question || question.header || "Codex requires input"}${options.length ? ` [${options.join(" / ")}]` : ""}`;
    })
    .join("\n");
}

function approvalPrompt(method: string, params: Record<string, any>) {
  if (method === "item/commandExecution/requestApproval")
    return params.reason || params.command || "Approve command execution?";
  if (method === "item/fileChange/requestApproval")
    return params.reason || "Approve the proposed file changes?";
  return params.reason || "Approve the requested permissions?";
}

function sandboxMode(
  mode: CodexAppServerLaunch["workspace"]["permissionMode"],
) {
  return mode === "full-workspace" ? "danger-full-access" : mode;
}

function appServerArgs(input: CodexAppServerLaunch) {
  const args = ["app-server", "--stdio"];
  if (input.workspace.networkMode === "restricted")
    args.push("--config", "sandbox_workspace_write.network_access=false");
  args.push(...codexBehaviourArgs(input.workspace));
  args.push(...codexProviderArgs(input.provider));
  return args;
}

export function createCodexAppServerBackend(
  options: {
    executable?: string;
    spawn?: Spawn;
    probe?: Probe;
    requestTimeoutMs?: number;
    killAfterMs?: number;
    onEvent?: (event: CodexAppServerEvent) => void;
    onInputRequest?: (request: CodexAppServerInputRequest) => void;
  } = {},
): CodexAppServerBackend {
  const executable = options.executable || "codex";
  const spawn = options.spawn || (nodeSpawn as unknown as Spawn);
  const probe =
    options.probe ||
    ((command, args, probeOptions) =>
      spawnSync(command, args, probeOptions) as any);
  const requestTimeoutMs = options.requestTimeoutMs || 10_000;
  const killAfterMs = options.killAfterMs || 3_000;
  const emit = options.onEvent || (() => undefined);
  const requestInput = options.onInputRequest || (() => undefined);

  return {
    detect(environment = {}) {
      const probeOptions = {
        encoding: "utf8",
        timeout: 3000,
        env: environment,
      };
      const result = probe(executable, ["app-server", "--help"], probeOptions);
      const versionResult =
        result.status === 0
          ? probe(executable, ["--version"], probeOptions)
          : null;
      return {
        available: !result.error && result.status === 0,
        executable,
        version: String(
          versionResult?.stdout || versionResult?.stderr || "",
        ).trim(),
        backend: "app-server",
      };
    },

    async launch(input) {
      if (input.workspace.approvalMode === ("on-failure" as any))
        throw new Error(
          "Codex App Server does not support approval mode on-failure",
        );
      if (
        input.workspace.permissionMode === "full-workspace" &&
        input.workspace.networkMode === "restricted"
      ) {
        throw new CodexAppServerLaunchError(
          "Codex App Server cannot enforce restricted network access in full-workspace mode",
          false,
        );
      }
      const child = spawn(executable, appServerArgs(input), {
        cwd: input.workspace.root,
        env: input.environment,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let nextId = 1;
      let closed = false;
      let turnStartSent = false;
      let cancelRequested = false;
      let sideEffectsObserved = false;
      let threadId = "";
      let turnId = "";
      let emittedResumeId = "";
      let lastUsage: Record<string, unknown> | null = null;
      let finalResult: {
        status: "completed" | "failed" | "cancelled";
        error?: Error;
      } | null = null;
      const pending = new Map<string | number, PendingRequest>();
      const serverRequests = new Map<string, ServerRequest>();
      let terminalResolve!: (result: {
        status: "completed" | "failed" | "cancelled";
        error?: Error;
      }) => void;
      const terminal = new Promise<{
        status: "completed" | "failed" | "cancelled";
        error?: Error;
      }>((resolve) => {
        terminalResolve = resolve;
      });
      let processClosedResolve!: () => void;
      const processClosed = new Promise<void>((resolve) => {
        processClosedResolve = resolve;
      });
      const finish = (result: {
        status: "completed" | "failed" | "cancelled";
        error?: Error;
      }) => {
        if (finalResult) return;
        finalResult = result;
        terminalResolve(result);
      };
      const within = <T>(promise: Promise<T>, ms: number) =>
        new Promise<T | undefined>((resolve) => {
          const timer = setTimeout(() => resolve(undefined), ms);
          promise.then((value) => {
            clearTimeout(timer);
            resolve(value);
          });
        });
      let termination: Promise<void> | null = null;
      const terminateProcess = () => {
        if (closed || !child.pid) return Promise.resolve();
        if (termination) return termination;
        termination = (async () => {
          child.kill("SIGTERM");
          const exited = await within(
            processClosed.then(() => true),
            killAfterMs,
          );
          if (!exited && !closed) child.kill("SIGKILL");
          await within(processClosed, killAfterMs);
        })();
        return termination;
      };

      const write = (message: unknown) => {
        if (closed || child.stdin.destroyed || child.stdin.writableEnded)
          throw new Error("Codex App Server connection is closed");
        child.stdin.write(`${JSON.stringify(message)}\n`);
      };
      const notify = (method: string, params: unknown = {}) =>
        write({ method, params });
      const request = (method: string, params: unknown) =>
        new Promise<any>((resolve, reject) => {
          const id = nextId++;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`Codex App Server request timed out: ${method}`));
          }, requestTimeoutMs);
          timer.unref?.();
          pending.set(id, { resolve, reject, timer });
          try {
            write({ method, id, params });
          } catch (error) {
            clearTimeout(timer);
            pending.delete(id);
            reject(error);
          }
        });
      const rejectPending = (reason: Error) => {
        for (const item of pending.values()) {
          clearTimeout(item.timer);
          item.reject(reason);
        }
        pending.clear();
      };

      const handleServerRequest = (message: ServerRequest) => {
        const params = message.params || {};
        const requestId = `codex:${message.id}`;
        if (message.method === "item/tool/requestUserInput") {
          const questions = Array.isArray(params.questions)
            ? params.questions
            : [];
          serverRequests.set(requestId, message);
          requestInput({
            requestId,
            kind: "user-input",
            prompt: questionPrompt(questions) || "Codex requires input",
            sensitive: questions.some((question: any) =>
              Boolean(question.isSecret),
            ),
            questions: questions.map((question: any) => ({
              id: String(question.id),
              header: String(question.header || ""),
              question: String(question.question || ""),
              sensitive: Boolean(question.isSecret),
              options: Array.isArray(question.options)
                ? question.options
                    .map((option: any) =>
                      String(option.label || option.value || ""),
                    )
                    .filter(Boolean)
                : [],
              allowOther: Boolean(question.isOther),
            })),
            raw: params,
          });
          return;
        }
        const kind = APPROVAL_METHODS.get(message.method as any);
        if (kind) {
          serverRequests.set(requestId, message);
          requestInput({
            requestId,
            kind,
            prompt: approvalPrompt(message.method, params),
            sensitive: false,
            options: ["accept", "acceptForSession", "decline", "cancel"],
            raw: params,
          });
          return;
        }
        write({
          id: message.id,
          error: {
            code: -32601,
            message: `Unsupported client request: ${message.method}`,
          },
        });
      };

      const handleNotification = (method: string, params: any) => {
        if (method === "thread/started" && params.thread?.id) {
          // The thread id also comes back from thread/start, and announcing the same session twice reads as two sessions.
          const startedId = String(params.thread.id);
          if (startedId !== emittedResumeId) {
            emittedResumeId = startedId;
            emit({ type: "runtime.resume", payload: { resumeId: startedId } });
          }
          return;
        }
        if (method === "item/agentMessage/delta" && params.delta) {
          emit({
            type: "output.delta",
            payload: { channel: "answer", delta: String(params.delta) },
          });
          return;
        }
        // Reasoning is not an answer and not terminal noise: it is the agent thinking out loud.
        if (
          method.startsWith("item/reasoning") &&
          (params.delta || params.text)
        ) {
          emit({
            type: "output.delta",
            payload: {
              channel: "reasoning",
              delta: String(params.delta || params.text),
            },
          });
          return;
        }
        if (method === "thread/tokenUsage/updated") {
          const usage = params.tokenUsage?.last || {};
          lastUsage = {
            inputTokens: Number(usage.inputTokens || 0),
            cachedInputTokens: Number(usage.cachedInputTokens || 0),
            outputTokens: Number(usage.outputTokens || 0),
            final: false,
          };
          emit({ type: "usage.updated", payload: lastUsage });
          return;
        }
        if (method === "item/started" || method === "item/completed") {
          const item = params.item || {};
          const completed = method === "item/completed";
          const steps = planSteps(item);
          if (steps.length) {
            emit({ type: "plan.updated", payload: { steps } });
            return;
          }
          if (
            [
              "commandExecution",
              "fileChange",
              "mcpToolCall",
              "dynamicToolCall",
              "collabAgentToolCall",
              "webSearch",
            ].includes(item.type)
          ) {
            sideEffectsObserved = true;
            emit({
              type: "tool.activity",
              payload: {
                id: item.id || `${item.type}:${params.turnId}`,
                name: item.type,
                status: toolStatus(item, completed),
                summary: toolSummary(item),
                detail: toolDetail(item),
                patch: toolPatch(item),
              },
            });
          }
          if (completed && item.type === "fileChange") {
            emit({
              type: "workspace.changed",
              payload: {
                paths: (item.changes || [])
                  .map((change: any) => change.path)
                  .filter(Boolean),
              },
            });
          }
          return;
        }
        if (method === "error") {
          if (!params.willRetry)
            emit({
              type: "run.error",
              payload: {
                code: "runtime_failed",
                message: errorMessage(params.error, "Codex App Server failed"),
                retryable: false,
              },
            });
          return;
        }
        if (method === "turn/completed") {
          const status = String(params.turn?.status || "failed");
          if (lastUsage)
            emit({
              type: "usage.updated",
              payload: { ...lastUsage, final: true },
            });
          const failure =
            status === "failed"
              ? new Error(errorMessage(params.turn?.error, "Codex turn failed"))
              : undefined;
          if (failure)
            emit({
              type: "run.error",
              payload: {
                code: "runtime_failed",
                message: failure.message,
                retryable: false,
              },
            });
          emit({ type: "runtime.terminal", payload: { status } });
          finish({
            status:
              status === "completed"
                ? "completed"
                : status === "interrupted"
                  ? "cancelled"
                  : "failed",
            error: failure,
          });
        }
      };

      const onMessage = (message: any) => {
        if (
          Object.prototype.hasOwnProperty.call(message, "id") &&
          (Object.prototype.hasOwnProperty.call(message, "result") ||
            Object.prototype.hasOwnProperty.call(message, "error")) &&
          !message.method
        ) {
          const item = pending.get(message.id);
          if (!item) return;
          clearTimeout(item.timer);
          pending.delete(message.id);
          if (message.error)
            item.reject(
              new Error(
                errorMessage(message.error, "Codex App Server request failed"),
              ),
            );
          else item.resolve(message.result);
          return;
        }
        if (
          Object.prototype.hasOwnProperty.call(message, "id") &&
          message.method
        )
          handleServerRequest(message);
        else if (message.method)
          handleNotification(message.method, message.params || {});
      };

      const stdout = createInterface({ input: child.stdout });
      stdout.on("line", (line) => {
        if (!line.trim()) return;
        try {
          onMessage(JSON.parse(line));
        } catch {
          const failure = new Error("Codex App Server emitted invalid JSON");
          emit({
            type: "run.error",
            payload: {
              code: "runtime_protocol_error",
              message: failure.message,
              retryable: false,
            },
          });
          finish({ status: "failed", error: failure });
          void terminateProcess();
        }
      });
      const stderr = createInterface({ input: child.stderr });
      stderr.on("line", (line) => {
        if (line)
          emit({
            type: "output.delta",
            payload: { channel: "stderr", delta: line },
          });
      });

      const spawned = new Promise<void>((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", (error) => reject(error));
      });
      child.once("close", (code, signal) => {
        closed = true;
        stdout.close();
        stderr.close();
        const reason = new Error(
          `Codex App Server exited (${signal || (code ?? "unknown")})`,
        );
        rejectPending(reason);
        if (!finalResult)
          finish(
            cancelRequested
              ? { status: "cancelled" }
              : { status: "failed", error: reason },
          );
        processClosedResolve();
      });

      try {
        await spawned;
        await request("initialize", {
          clientInfo: {
            name: "vibe_kanban",
            title: "Vibe Kanban",
            version: "1.0.0",
          },
          capabilities: { experimentalApi: true },
        });
        notify("initialized");
        const thread = input.resumeId
          ? await request("thread/resume", {
              threadId: input.resumeId,
              model: input.model,
              cwd: input.workspace.root,
              approvalPolicy: input.workspace.approvalMode,
              sandbox: sandboxMode(input.workspace.permissionMode),
              excludeTurns: true,
            })
          : await request("thread/start", {
              model: input.model,
              cwd: input.workspace.root,
              approvalPolicy: input.workspace.approvalMode,
              sandbox: sandboxMode(input.workspace.permissionMode),
              serviceName: "vibe-kanban",
            });
        threadId = String(thread?.thread?.id || "");
        if (!threadId)
          throw new Error("Codex App Server did not return a thread id");
        if (emittedResumeId !== threadId) {
          emittedResumeId = threadId;
          emit({ type: "runtime.resume", payload: { resumeId: threadId } });
        }
        turnStartSent = true;
        const turn = await request("turn/start", {
          threadId,
          input: [{ type: "text", text: input.prompt }],
        });
        turnId = String(turn?.turn?.id || "");
        if (!turnId)
          throw new Error("Codex App Server did not return a turn id");
      } catch (error) {
        const fallbackEligible = !turnStartSent && !sideEffectsObserved;
        await terminateProcess();
        throw new CodexAppServerLaunchError(
          error instanceof Error ? error.message : String(error),
          fallbackEligible,
          error,
        );
      }

      const active: ActiveCodexAppServer = {
        get pid() {
          return child.pid;
        },
        get threadId() {
          return threadId;
        },
        get turnId() {
          return turnId;
        },
        done: terminal,
        canFallback() {
          return !turnStartSent && !sideEffectsObserved;
        },
        hasSideEffects() {
          return sideEffectsObserved;
        },
        async answer(requestId, answer) {
          const serverRequest = serverRequests.get(requestId);
          if (!serverRequest)
            throw new Error("pending Codex App Server input request not found");
          let result: Record<string, unknown>;
          if (
            typeof answer === "string" &&
            serverRequest.method === "item/tool/requestUserInput"
          ) {
            const questionId = String(
              serverRequest.params?.questions?.[0]?.id || "answer",
            );
            result = { answers: { [questionId]: { answers: [answer] } } };
          } else if (
            serverRequest.method === "item/permissions/requestApproval"
          ) {
            const decision =
              typeof answer === "string"
                ? answer.trim()
                : "decision" in answer
                  ? answer.decision
                  : "decline";
            const accepted = /^(accept|approve|approved|yes|y)$/i.test(
              decision,
            );
            const session =
              /^(acceptforsession|accept for session|session)$/i.test(decision);
            result = {
              permissions:
                accepted || session
                  ? serverRequest.params?.permissions || {}
                  : {},
              scope: session ? "session" : "turn",
            };
          } else if (typeof answer === "string") {
            const normalized = answer.trim();
            const decision = /^(accept|approve|approved|yes|y)$/i.test(
              normalized,
            )
              ? "accept"
              : /^(acceptforsession|accept for session|session)$/i.test(
                    normalized,
                  )
                ? "acceptForSession"
                : /^(cancel|stop)$/i.test(normalized)
                  ? "cancel"
                  : "decline";
            result = { decision };
          } else if ("result" in answer) result = answer.result;
          else if (
            serverRequest.method === "item/tool/requestUserInput" &&
            "answers" in answer
          ) {
            result = {
              answers: Object.fromEntries(
                Object.entries(answer.answers).map(([id, values]) => [
                  id,
                  { answers: Array.isArray(values) ? values : [values] },
                ]),
              ),
            };
          } else if ("decision" in answer)
            result = { decision: answer.decision };
          else throw new Error("invalid answer for Codex App Server request");
          write({ id: serverRequest.id, result });
          serverRequests.delete(requestId);
        },
        async input(value) {
          await request("turn/steer", {
            threadId,
            expectedTurnId: turnId,
            input: [{ type: "text", text: value }],
          });
        },
        async interrupt() {
          if (!turnId || closed) return;
          await request("turn/interrupt", { threadId, turnId });
        },
        async cancel() {
          if (closed || finalResult) return;
          cancelRequested = true;
          try {
            await active.interrupt();
          } catch {}
          await within(terminal, killAfterMs);
          if (!finalResult) finish({ status: "cancelled" });
          await terminateProcess();
        },
        async close() {
          if (closed) return;
          try {
            if (turnId && !finalResult) await active.cancel();
          } catch {}
          if (closed) return;
          await terminateProcess();
        },
      };
      return active;
    },
  };
}

/** Structural adapter for the shared RuntimeBackend contract. */
export function createCodexAppServerRuntimeBackend(
  options: {
    executable?: string;
    spawn?: Spawn;
    probe?: Probe;
    requestTimeoutMs?: number;
  } = {},
): RuntimeBackend {
  return {
    id: "codex" as const,
    name: "Codex",
    backend: "app-server" as const,
    detect(environment: Record<string, string>) {
      const detection =
        createCodexAppServerBackend(options).detect(environment);
      return {
        id: "codex",
        name: "Codex",
        backend: "app-server",
        executable: detection.executable,
        available: detection.available,
        version: detection.version,
        degradedReason: detection.available
          ? undefined
          : "codex app-server is unavailable",
        supportsResume: true,
        supportsStructuredEvents: true,
      };
    },
    async launch(input: RuntimeBackendLaunch) {
      const backend = createCodexAppServerBackend({
        ...options,
        killAfterMs: input.killAfterMs,
        onEvent: input.emit,
        onInputRequest: (request) =>
          input.emit({ type: "input.requested", payload: request }),
      });
      const active = await backend.launch(input);
      return {
        processId: active.pid,
        input: (value: string) => active.input(value),
        answer: (requestId: string, response: RuntimeInputResponse) =>
          active.answer(requestId, response as CodexAppServerAnswer | string),
        cancel: () => active.cancel(),
        close: () => active.close(),
        done: active.done,
        hasSideEffects: () => active.hasSideEffects(),
      };
    },
  };
}
