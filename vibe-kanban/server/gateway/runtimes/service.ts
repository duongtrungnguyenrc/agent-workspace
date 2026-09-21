import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  codexAcceptsProvider,
  codexRuntime,
  claudeRuntime,
} from "./adapters.ts";
import { createCodexAppServerRuntimeBackend } from "./codex-app-server.ts";
import { createClaudeSdkBackend } from "./claude-sdk.ts";
import {
  ensureManagedCodexHome,
  inheritedCodexCredential,
  unsetCredentialNotice,
} from "./codex-config.ts";
import type {
  RuntimeBackend,
  RuntimeDefinition,
  RuntimeDetection,
  RuntimeEvent,
  RuntimeHandle,
  RuntimeInputResponse,
  RuntimeLaunch,
  RuntimeProvider,
  RuntimeTerminal,
} from "./types.ts";
import { registerSensitiveValue } from "../security.ts";

const require = createRequire(import.meta.url);
const SAFE_ENV = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TERM",
  "COLORTERM",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "XDG_CONFIG_HOME",
];
const RUNTIME_ENV = new Set([
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_PROFILE",
]);
// What a runtime says when the thread it was asked to resume is gone.
const STALE_THREAD =
  /(thread|session|conversation|rollout)[^.]{0,40}(not found|unknown|missing|invalid|does not exist|no such)|(not found|unknown|missing|invalid|no such)[^.]{0,20}(thread|session|conversation)/i;
const CREDENTIAL_ENV =
  /(?:^|_)(?:(?:API|AI)_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET(?:_ACCESS)?_KEY|CREDENTIALS)$/;

/**
 * Builds the environment a runtime is launched with. Beyond the always-safe host variables, a value passes when it is
 * a known runtime variable, looks like a credential, or is one the selected provider declared: a proxy or router may
 * name its own variables, and dropping them would leave the CLI pointed at the vendor default.
 */
function runtimeEnvironment(
  extra: Record<string, string> = {},
  declared: { allow?: string[]; secret?: string[] } = {},
) {
  const safe: Record<string, string> = {};
  const allow = new Set(declared.allow || []);
  const secrets = new Set(declared.secret || []);
  for (const key of SAFE_ENV)
    if (process.env[key]) safe[key] = String(process.env[key]);
  for (const [key, value] of Object.entries(extra))
    if (RUNTIME_ENV.has(key) || CREDENTIAL_ENV.test(key) || allow.has(key)) {
      safe[key] = value;
      if (CREDENTIAL_ENV.test(key) || secrets.has(key))
        registerSensitiveValue(value);
    }
  const built: Record<string, string> = {
    ...safe,
    VIBE_KANBAN_RUNTIME: "1",
    NO_COLOR: "1",
  };
  return built;
}

function cliDetection(
  definition: RuntimeDefinition,
  env: Record<string, string>,
): RuntimeDetection {
  const result = spawnSync(definition.executable, definition.detectArgs, {
    encoding: "utf8",
    timeout: 3000,
    env,
  });
  return {
    id: definition.id,
    name: definition.name,
    backend: "cli",
    executable: definition.executable,
    available: !result.error && result.status === 0,
    version: String(result.stdout || result.stderr || "").trim(),
    supportsResume: true,
    supportsStructuredEvents: true,
  };
}

function responseText(value: RuntimeInputResponse) {
  if (typeof value === "string") return value;
  if (typeof value.decision === "string") return value.decision;
  if (value.answers && typeof value.answers === "object")
    return Object.entries(value.answers as Record<string, unknown>)
      .map(
        ([key, answer]) =>
          `${key}: ${Array.isArray(answer) ? answer.join(", ") : String(answer)}`,
      )
      .join("\n");
  return JSON.stringify(value);
}

function launchCli(
  definition: RuntimeDefinition,
  input: RuntimeLaunch & {
    workspace: any;
    environment: Record<string, string>;
    killAfterMs: number;
    emit(event: RuntimeEvent): void;
  },
): Promise<RuntimeHandle> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      definition.executable,
      definition.buildArgs({ ...input, workspace: input.workspace }),
      {
        cwd: input.workspace.root,
        env: input.environment,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let stopping = false;
    let spawned = false;
    let settle!: (value: RuntimeTerminal) => void;
    const done = new Promise<RuntimeTerminal>((doneResolve) => {
      settle = doneResolve;
    });
    const consume = (channel: "stdout" | "stderr", chunk: Buffer) => {
      if (channel === "stderr") {
        stderr += chunk.toString();
        while (stderr.includes("\n")) {
          const [line, ...rest] = stderr.split("\n");
          stderr = rest.join("\n");
          if (line)
            input.emit({
              type: "output.delta",
              payload: { channel, delta: line },
            });
        }
        return;
      }
      stdout += chunk.toString();
      while (stdout.includes("\n")) {
        const [line, ...rest] = stdout.split("\n");
        stdout = rest.join("\n");
        for (const event of definition.parseLine(line)) input.emit(event);
      }
    };
    const handle: RuntimeHandle = {
      get processId() {
        return child.pid;
      },
      input(value) {
        if (child.stdin.destroyed || child.stdin.writableEnded)
          throw new Error("runtime does not accept additional stdin input");
        child.stdin.write(`${definition.encodeInput?.(value) || value}\n`);
      },
      answer(_requestId, response) {
        handle.input(responseText(response));
      },
      async cancel() {
        if (child.exitCode !== null) return;
        stopping = true;
        child.kill("SIGTERM");
        await new Promise<void>((cancelResolve) => {
          const timer = setTimeout(() => {
            if (child.exitCode === null) child.kill("SIGKILL");
            cancelResolve();
          }, input.killAfterMs);
          child.once("exit", () => {
            clearTimeout(timer);
            cancelResolve();
          });
        });
      },
      done,
      hasSideEffects: () => false,
    };
    child.once("spawn", () => {
      spawned = true;
      if (definition.promptOnStdin) handle.input(input.prompt);
      else child.stdin.end();
      resolve(handle);
    });
    child.stdout.on("data", (chunk) => consume("stdout", chunk));
    child.stderr.on("data", (chunk) => consume("stderr", chunk));
    child.once("error", (error) => {
      if (!spawned) reject(Object.assign(error, { fallbackEligible: true }));
      else
        input.emit({
          type: "run.error",
          payload: {
            code: "runtime_unavailable",
            message: error.message,
            retryable: false,
          },
        });
    });
    child.once("close", (code) => {
      if (stdout.trim())
        for (const event of definition.parseLine(stdout.trim()))
          input.emit(event);
      if (stderr.trim())
        input.emit({
          type: "output.delta",
          payload: { channel: "stderr", delta: stderr.trim() },
        });
      settle({
        status: stopping ? "cancelled" : code === 0 ? "completed" : "failed",
        ...(code && !stopping
          ? {
              error: new Error(
                `${definition.name} CLI exited with code ${code}`,
              ),
            }
          : {}),
      });
    });
  });
}

function cliBackend(definition: RuntimeDefinition): RuntimeBackend {
  return {
    id: definition.id,
    name: definition.name,
    backend: "cli",
    detect: (env) => cliDetection(definition, env),
    launch: (input) => launchCli(definition, input),
  };
}

function claudeSdkDetection(): RuntimeDetection {
  try {
    require.resolve("@anthropic-ai/claude-agent-sdk");
    return {
      id: "claude-code",
      name: "Claude Agent",
      backend: "sdk",
      available: true,
      version: "agent-sdk",
      supportsResume: true,
      supportsStructuredEvents: true,
    };
  } catch (error) {
    return {
      id: "claude-code",
      name: "Claude Agent",
      backend: "sdk",
      available: false,
      version: "",
      degradedReason: error instanceof Error ? error.message : String(error),
      supportsResume: true,
      supportsStructuredEvents: true,
    };
  }
}

export function createRuntimeManager(
  persistence: any,
  options: {
    runtimes?: RuntimeDefinition[];
    backends?: RuntimeBackend[];
    killAfterMs?: number;
    withLaunchConfig?: (
      input: { runtimeId: string; model: string },
      action: (config: {
        model?: string;
        environment?: Record<string, string>;
        allowEnv?: string[];
        secretEnv?: string[];
        provider?: RuntimeProvider;
      }) => any,
    ) => Promise<any>;
    onHeartbeat?: (session: any) => void;
    unroutedNotice?: () => string | null;
    /**
     * Turns the tags a person wrote into the documents they stand for. It runs here rather than in the browser so
     * that a message typed in the web UI, the CLI or from a phone all reach the agent carrying the same context.
     */
    expandPrompt?: (
      text: string,
      workspaceRoot: string,
    ) => { prompt: string; resolved: Array<{ kind: string; id: string }> };
    /** Injectable so tests decide what Codex's own configuration says, rather than whatever this machine has. */
    inheritedCredential?: typeof inheritedCodexCredential;
    /**
     * Where the Codex home Vibe Kanban owns lives. Given one, runs stop reading the host's Codex configuration and
     * are described entirely by the workspace, the provider registry, and the vault.
     */
    codexHomeRoot?: string;
  } = {},
) {
  const legacyDefinitions = options.runtimes || [codexRuntime, claudeRuntime];
  const cli = new Map(
    legacyDefinitions.map((item) => [item.id, cliBackend(item)]),
  );
  const primary = new Map<RuntimeBackend["id"], RuntimeBackend>();
  if (options.backends)
    for (const backend of options.backends) primary.set(backend.id, backend);
  else if (!options.runtimes) {
    primary.set("codex", createCodexAppServerRuntimeBackend());
    primary.set("claude-code", {
      ...(createClaudeSdkBackend() as any),
      detect: () => claudeSdkDetection(),
    });
  }
  const running = new Map<
    string,
    { handle: RuntimeHandle; detach(): void; heartbeat: NodeJS.Timeout }
  >();
  const emit = (session: any, event: RuntimeEvent) => {
    const { type, payload } = event;
    options.onHeartbeat?.(session);
    if (type === "runtime.resume") {
      persistence.updateSession(session.id, payload);
      persistence.appendEvent(session.runId, type, payload);
      return;
    }
    if (type === "usage.updated") {
      persistence.saveUsage(session.runId, payload);
      return;
    }
    if (type === "tool.activity") {
      persistence.saveTool({ ...payload, runId: session.runId });
      return;
    }
    if (type === "input.requested") {
      const rawKind = String(payload.kind || "text");
      const kind =
        rawKind.includes("approval") || rawKind === "permission"
          ? "approval"
          : rawKind === "user-input" || rawKind === "question"
            ? "questions"
            : "text";
      persistence.requestInput(session.id, {
        ...payload,
        kind,
        metadata: payload.metadata || {
          options: payload.options,
          questions: payload.questions,
        },
      });
      return;
    }
    if (type === "input.cancelled") {
      persistence.cancelInput(
        session.id,
        String(payload.requestId || ""),
        String(payload.reason || "runtime_cancelled"),
      );
      return;
    }
    if (type !== "runtime.terminal")
      persistence.appendEvent(session.runId, type, payload);
  };
  /**
   * A message on its way to a runtime, with whatever the person tagged carried alongside it. The conversation keeps
   * the message as typed; only the copy the agent reads grows, and the run records what the tags turned out to be so
   * the transcript can say which skill or ticket was pulled in.
   */
  const expand = (session: any, workspace: any, text: string) => {
    if (!options.expandPrompt || !text) return text;
    try {
      const { prompt, resolved } = options.expandPrompt(text, workspace.root);
      if (resolved.length)
        persistence.appendEvent(session.runId, "context.tagged", {
          items: resolved.map((item) => ({ kind: item.kind, id: item.id })),
          reason: resolved
            .map((item) => `${item.id} (${item.kind})`)
            .join(", "),
        });
      return prompt;
    } catch {
      // A tag that cannot be looked up is not a reason to lose the message.
      return text;
    }
  };

  const detected = (id: RuntimeBackend["id"]) => {
    const env = runtimeEnvironment();
    const preferred = primary.get(id);
    const preferredResult = preferred?.detect(env);
    if (preferredResult?.available) return preferredResult;
    const fallback = cli.get(id)?.detect(env);
    if (fallback?.available)
      return {
        ...fallback,
        degradedReason:
          preferredResult?.degradedReason ||
          `${preferred?.backend || "preferred"} backend unavailable`,
      };
    return preferredResult || fallback!;
  };
  return {
    list() {
      return [...new Set([...cli.keys(), ...primary.keys()])].map(detected);
    },
    active() {
      return [...running.keys()].map((id) => persistence.session(id));
    },
    async launch(input: RuntimeLaunch) {
      if (running.has(input.sessionId))
        throw new Error("runtime session is already active");
      const session = persistence.session(input.sessionId);
      const workspace = persistence.workspace(session.workspaceId);
      const fallback = cli.get(session.runtimeId);
      if (!fallback) throw new Error("runtime is not supported");
      const tagged = expand(session, workspace, input.prompt);
      if (tagged !== input.prompt) input = { ...input, prompt: tagged };
      // A conversation continues where it left off: the caller may name a thread, and otherwise the session carries one.
      const resumeId = input.resumeId || session.resumeId || undefined;
      const launchWith = async (
        resolved: {
          model?: string;
          environment?: Record<string, string>;
          allowEnv?: string[];
          secretEnv?: string[];
          provider?: RuntimeProvider;
        } = {},
      ) => {
        persistence.transitionSession(session.id, "starting", { resumeId });
        // A run that resolved no provider inherits whatever the agent's own configuration says, which is worth recording.
        if (!(resolved.provider || input.provider)) {
          const notice = options.unroutedNotice?.();
          if (notice)
            emit(session, {
              type: "route.selected",
              payload: { modelId: "", reason: notice },
            });
        }
        const failLaunch = (error: unknown) => {
          const failure =
            error instanceof Error ? error : new Error(String(error));
          emit(session, {
            type: "run.error",
            payload: {
              code: "runtime_unavailable",
              message: failure.message,
              retryable: false,
            },
          });
          const current = persistence.session(session.id);
          if (!["completed", "failed", "cancelled"].includes(current.status))
            persistence.transitionSession(session.id, "failed");
          return failure;
        };
        const provider = resolved.provider || input.provider;
        const routed = Boolean(provider);
        /**
         * A provider the runtime cannot be told about is worse than none: the run would quietly fall back to the
         * host's own configuration and bill whatever that names, or fail for a variable nobody chose. Refusing here
         * says which pairing is impossible while the person still has the settings open.
         */
        if (
          session.runtimeId === "codex" &&
          routed &&
          !codexAcceptsProvider(provider)
        )
          throw failLaunch(
            new Error(
              `Codex cannot use the ${provider?.protocol || "selected"} provider "${provider?.name || provider?.id}". Pick an OpenAI-compatible model or route for this run, or switch the runtime to Claude.`,
            ),
          );
        /**
         * A run that resolved no provider is left to the agent's own configuration, and for Codex that configuration
         * may name a third-party provider and the variable holding its key. Stripping that variable while still
         * obeying the file that asks for it is how a correctly configured workspace ends up told a variable is
         * missing, so the fallback carries exactly the one key that configuration names — and says so when it cannot.
         */
        /**
         * An operator who set CODEX_HOME has said which Codex home to use, so that one is honoured; otherwise the run
         * gets the one Vibe Kanban owns, and the host's provider, profile and MCP servers stay out of it.
         */
        const codexRun = session.runtimeId === "codex";
        const codexHome =
          process.env.CODEX_HOME ||
          (codexRun && options.codexHomeRoot
            ? ensureManagedCodexHome(options.codexHomeRoot)
            : "");
        const inherited =
          !routed && codexRun
            ? (options.inheritedCredential || inheritedCodexCredential)({
                ...process.env,
                ...(codexHome ? { CODEX_HOME: codexHome } : {}),
              })
            : ({ status: "none" } as const);
        if (inherited.status === "unset")
          emit(session, {
            type: "runtime.credential",
            payload: { reason: unsetCredentialNotice(inherited.config) },
          });
        const carried =
          inherited.status === "inherited"
            ? { [inherited.config.envKey]: inherited.value }
            : {};
        const env = runtimeEnvironment(
          { ...carried, ...(resolved.environment || input.environment) },
          {
            allow: [...(resolved.allowEnv || []), ...Object.keys(carried)],
            secret: [...(resolved.secretEnv || []), ...Object.keys(carried)],
          },
        );
        if (codexHome) env.CODEX_HOME = codexHome;
        if (inherited.status === "inherited")
          emit(session, {
            type: "runtime.credential",
            payload: {
              reason: `No model or route was selected, so this run used Codex's own configuration (${inherited.config.configPath}) and the ${inherited.config.envKey} this machine already has.`,
            },
          });
        const preferred = primary.get(session.runtimeId);
        const forceCli =
          session.runtimeId === "codex" &&
          workspace.approvalMode === "on-failure";
        let selected = forceCli || !preferred ? fallback : preferred;
        let reason = forceCli
          ? "Codex App Server does not support on-failure approvals"
          : !preferred
            ? "no preferred backend configured"
            : "";
        const preferredDetection =
          selected === preferred ? preferred?.detect(env) : null;
        if (preferredDetection && !preferredDetection.available) {
          selected = fallback;
          reason =
            preferredDetection.degradedReason ||
            "preferred backend unavailable";
        }
        if (!selected || !selected.detect(env).available)
          throw failLaunch(
            new Error(
              `${selected?.name || session.runtimeId} runtime is unavailable`,
            ),
          );
        let runErrorEmitted = false;
        const backendInput = {
          ...input,
          resumeId,
          model: resolved.model || input.model,
          provider,
          workspace,
          environment: env,
          killAfterMs: options.killAfterMs || 3000,
          emit: (event: RuntimeEvent) => {
            if (event.type === "run.error") runErrorEmitted = true;
            emit(session, event);
          },
        };
        /**
         * A thread the agent no longer has is not a reason to lose the message. The run starts over on a fresh thread,
         * carrying a summary of what was already said, and the conversation records why.
         */
        const relaunchWithoutThread = async (
          backend: RuntimeBackend,
          why: string,
        ) => {
          const digest =
            persistence.conversationDigestForRun?.(session.runId) || "";
          persistence.clearSessionResume?.(session.id);
          emit(session, {
            type: "runtime.context",
            payload: {
              reason: `The previous agent thread could not be resumed (${why}), so this run started fresh${digest ? " with a summary of the conversation" : ""}.`,
            },
          });
          return backend.launch({
            ...backendInput,
            resumeId: undefined,
            prompt: digest ? `${digest}\n\n${input.prompt}` : input.prompt,
          });
        };
        let handle: RuntimeHandle;
        try {
          handle = await selected.launch(backendInput);
        } catch (error) {
          if (
            ["completed", "failed", "cancelled"].includes(
              persistence.session(session.id).status,
            )
          )
            return persistence.session(session.id);
          const message =
            error instanceof Error ? error.message : String(error);
          if (selected !== fallback && (error as any)?.fallbackEligible) {
            reason = message;
            selected = fallback;
            try {
              handle = await fallback.launch(backendInput);
            } catch (fallbackError) {
              if (!backendInput.resumeId) throw failLaunch(fallbackError);
              try {
                handle = await relaunchWithoutThread(
                  fallback,
                  fallbackError instanceof Error
                    ? fallbackError.message
                    : String(fallbackError),
                );
              } catch (freshError) {
                throw failLaunch(freshError);
              }
            }
          } else if (backendInput.resumeId) {
            try {
              handle = await relaunchWithoutThread(selected, message);
            } catch (freshError) {
              throw failLaunch(freshError);
            }
          } else throw failLaunch(error);
        }
        if (
          ["completed", "failed", "cancelled"].includes(
            persistence.session(session.id).status,
          )
        ) {
          try {
            await handle.cancel();
          } catch {}
          try {
            await handle.close?.();
          } catch {}
          return persistence.session(session.id);
        }
        const activate = (
          activeHandle: RuntimeHandle,
          activeBackend: RuntimeBackend,
          activeReason = "",
        ) => {
          persistence.appendEvent(session.runId, "runtime.backend", {
            backend: activeBackend.backend,
            fallback: activeBackend === fallback,
            reason: activeReason || undefined,
          });
          const current = persistence.session(session.id);
          if (current.status === "starting")
            persistence.transitionSession(session.id, "running", {
              processId: activeHandle.processId,
            });
          else
            persistence.updateSession(session.id, {
              processId: activeHandle.processId,
            });
          const heartbeat = setInterval(
            () => options.onHeartbeat?.(session),
            30_000,
          );
          heartbeat.unref();
          const detach = persistence.attachRuntime(session.id, {
            input: (value: RuntimeInputResponse, requestId: string) =>
              activeHandle.answer
                ? activeHandle.answer(requestId, value)
                : activeHandle.input(responseText(value)),
            cancel: () => activeHandle.cancel(),
          });
          running.set(session.id, { handle: activeHandle, detach, heartbeat });
          void activeHandle.done.then(async (terminal) => {
            const attached = running.get(session.id);
            if (attached?.handle !== activeHandle) return;
            running.delete(session.id);
            clearInterval(heartbeat);
            detach();
            try {
              await activeHandle.close?.();
            } catch {}
            if (
              activeBackend !== fallback &&
              terminal.status === "failed" &&
              (terminal.error as any)?.fallbackEligible
            ) {
              try {
                const fallbackHandle = await fallback.launch(backendInput);
                if (
                  ["completed", "failed", "cancelled"].includes(
                    persistence.session(session.id).status,
                  )
                ) {
                  try {
                    await fallbackHandle.cancel();
                  } catch {}
                  try {
                    await fallbackHandle.close?.();
                  } catch {}
                  return;
                }
                activate(
                  fallbackHandle,
                  fallback,
                  terminal.error?.message ||
                    "preferred backend failed before output",
                );
                return;
              } catch (fallbackError) {
                terminal = {
                  status: "failed",
                  error:
                    fallbackError instanceof Error
                      ? fallbackError
                      : new Error(String(fallbackError)),
                };
              }
            }
            persistence.cancelPendingInputs?.(
              session.id,
              terminal.status === "cancelled"
                ? "runtime_cancelled"
                : "runtime_terminal",
            );
            const latest = persistence.session(session.id);
            if (
              terminal.status === "failed" &&
              terminal.error &&
              STALE_THREAD.test(terminal.error.message)
            )
              persistence.clearSessionResume?.(session.id);
            if (
              terminal.status === "failed" &&
              terminal.error &&
              !runErrorEmitted
            )
              emit(session, {
                type: "run.error",
                payload: {
                  code: "runtime_failed",
                  message: terminal.error.message,
                  retryable: false,
                },
              });
            if (!["completed", "failed", "cancelled"].includes(latest.status))
              persistence.transitionSession(session.id, terminal.status);
          });
        };
        activate(handle, selected, reason);
        return persistence.session(session.id);
      };
      return input.model && options.withLaunchConfig
        ? options.withLaunchConfig(
            { runtimeId: session.runtimeId, model: input.model },
            launchWith,
          )
        : launchWith();
    },
    async cancel(sessionId: string) {
      const active = running.get(sessionId);
      if (!active)
        return persistence.cancelRun(persistence.session(sessionId).runId);
      const session = persistence.session(sessionId);
      if (["running", "waiting_for_input"].includes(session.status))
        persistence.transitionSession(sessionId, "stopping");
      else if (session.status === "starting")
        persistence.transitionSession(sessionId, "cancelled");
      await active.handle.cancel();
      return persistence.session(sessionId);
    },
    input(sessionId: string, value: string) {
      const active = running.get(sessionId);
      if (!active) throw new Error("runtime session is not connected");
      const session = persistence.session(sessionId);
      active.handle.input(
        expand(session, persistence.workspace(session.workspaceId), value),
      );
      return { delivered: true };
    },
    close: async () => {
      await Promise.all(
        [...running.entries()].map(async ([sessionId, active]) => {
          const session = persistence.session(sessionId);
          if (["running", "waiting_for_input"].includes(session.status))
            persistence.transitionSession(sessionId, "stopping");
          else if (session.status === "starting")
            persistence.transitionSession(sessionId, "cancelled");
          await active.handle.cancel();
          await active.handle.close?.();
        }),
      );
    },
  };
}
