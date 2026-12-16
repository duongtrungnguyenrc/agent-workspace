import { randomUUID } from "node:crypto";
import type { RuntimeDefinition, RuntimeProvider } from "./types.ts";

function json(line: string) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function text(value: any) {
  return String(
    value?.text ||
      value?.delta ||
      value?.aggregated_output ||
      (typeof value?.message === "string"
        ? value.message
        : value?.message?.content) ||
      value?.error?.message ||
      value?.result ||
      "",
  );
}

/**
 * Codex selects its endpoint through `model_provider` in its own config file. A run routed to a configured provider
 * declares that provider on the command line instead, so the workspace config on the host cannot redirect the run
 * or ask for a credential variable Vibe Kanban never injects. Anthropic endpoints are left alone: Codex cannot speak
 * to one, so the host config remains the only sensible source.
 */
/** The agent settings a run carries: how hard Codex thinks, and whether it may search the web. */
export function codexBehaviourArgs(workspace: {
  reasoningEffort?: string;
  webSearch?: boolean;
  networkMode?: string;
}) {
  const effort = ["low", "medium", "high"].includes(
    String(workspace?.reasoningEffort),
  )
    ? String(workspace.reasoningEffort)
    : "medium";
  const search =
    Boolean(workspace?.webSearch) && workspace?.networkMode !== "restricted";
  return [
    "--config",
    `model_reasoning_effort=${JSON.stringify(effort)}`,
    "--config",
    `web_search=${JSON.stringify(search ? "live" : "disabled")}`,
    "--config",
    // Apply Codex's credential-name exclusions without replacing operator filters.
    "shell_environment_policy.ignore_default_excludes=false",
  ];
}

/**
 * Whether Codex can be pointed at this provider at all. It speaks the OpenAI wire protocols, so an
 * anthropic-compatible endpoint is not something it can be configured to use — and a provider it cannot be told
 * about would leave the host's own configuration deciding the run instead.
 */
export function codexAcceptsProvider(provider?: RuntimeProvider) {
  return Boolean(
    provider &&
    provider.baseUrl &&
    provider.protocol !== "anthropic-compatible",
  );
}

export function codexProviderArgs(provider?: RuntimeProvider) {
  if (!codexAcceptsProvider(provider) || !provider) return [];
  const key = provider.id.replace(/[^a-zA-Z0-9_-]/g, "_") || "provider";
  const args = ["--config", `model_provider=${JSON.stringify(key)}`];
  const set = (field: string, value: string) =>
    args.push(
      "--config",
      `model_providers.${key}.${field}=${JSON.stringify(value)}`,
    );
  set("name", provider.name || provider.id);
  set("base_url", provider.baseUrl);
  set("wire_api", provider.wireApi === "responses" ? "responses" : "chat");
  if (provider.authVar) set("env_key", provider.authVar);
  return args;
}

export const codexRuntime: RuntimeDefinition = {
  id: "codex",
  name: "Codex",
  executable: "codex",
  detectArgs: ["--version"],
  buildArgs(input) {
    const args = [
      "exec",
      "--json",
      "--color",
      "never",
      "--skip-git-repo-check",
    ];
    if (input.resumeId) args.push("resume", input.resumeId);
    if (!input.resumeId) args.push("--cd", input.workspace.root);
    if (
      input.workspace.permissionMode === "full-workspace" &&
      input.workspace.approvalMode === "never"
    )
      args.push("--dangerously-bypass-approvals-and-sandbox");
    else {
      const sandbox =
        input.workspace.permissionMode === "full-workspace"
          ? "danger-full-access"
          : input.workspace.permissionMode;
      args.push("--config", `sandbox_mode=${JSON.stringify(sandbox)}`);
      args.push(
        "--config",
        `approval_policy=${JSON.stringify(input.workspace.approvalMode)}`,
      );
      if (input.workspace.networkMode === "restricted")
        args.push("--config", "sandbox_workspace_write.network_access=false");
    }
    args.push(...codexBehaviourArgs(input.workspace));
    args.push(...codexProviderArgs(input.provider));
    if (input.model) args.push("--model", input.model);
    args.push(input.prompt);
    return args;
  },
  parseLine(line) {
    const event = json(line);
    if (!event)
      return [
        { type: "output.delta", payload: { channel: "stdout", delta: line } },
      ];
    if (event.type === "thread.started")
      return [
        { type: "runtime.resume", payload: { resumeId: event.thread_id } },
      ];
    if (event.type === "turn.failed")
      return [
        {
          type: "run.error",
          payload: {
            code: "runtime_failed",
            message: text(event.error || event),
            retryable: false,
          },
        },
      ];
    if (event.type === "item.completed" && event.item?.type === "agent_message")
      return [
        {
          type: "output.delta",
          payload: { channel: "answer", delta: text(event.item) },
        },
      ];
    if (event.type === "item.completed" && event.item?.type === "error")
      return [
        {
          type: "run.error",
          payload: {
            code: "runtime_failed",
            message: text(event.item) || "Codex runtime failed",
            retryable: false,
          },
        },
      ];
    if (event.item?.type === "request_user_input")
      return [
        {
          type: "input.requested",
          payload: {
            requestId: event.item.id || randomUUID(),
            prompt: text(event.item) || "Codex requires input",
            sensitive: false,
          },
        },
      ];
    if (event.item?.type === "file_change")
      return [
        {
          type: "workspace.changed",
          payload: {
            paths:
              event.item.changes
                ?.map((change: any) => change.path)
                .filter(Boolean) || [],
          },
        },
      ];
    if (event.type === "item.started" || event.type === "item.completed")
      return [
        {
          type: "tool.activity",
          payload: {
            id: event.item?.id || randomUUID(),
            name: event.item?.type || "codex",
            status: event.type === "item.started" ? "running" : "completed",
            summary: text(event.item).slice(0, 8192),
            detail: String(event.item?.aggregated_output || "").slice(
              0,
              16_384,
            ),
          },
        },
      ];
    if (event.type === "turn.completed" && event.usage)
      return [
        {
          type: "usage.updated",
          payload: {
            inputTokens: event.usage.input_tokens || 0,
            cachedInputTokens: event.usage.cached_input_tokens || 0,
            outputTokens: event.usage.output_tokens || 0,
            final: true,
          },
        },
      ];
    return [];
  },
};

export const claudeRuntime: RuntimeDefinition = {
  id: "claude-code",
  name: "Claude Code",
  executable: "claude",
  detectArgs: ["--version"],
  promptOnStdin: true,
  buildArgs(input) {
    const args = [
      "--print",
      "--verbose",
      "--output-format",
      "stream-json",
      "--input-format",
      "stream-json",
      "--include-partial-messages",
    ];
    if (input.resumeId) args.push("--resume", input.resumeId);
    if (input.model) args.push("--model", input.model);
    const permission =
      input.workspace.permissionMode === "read-only"
        ? "plan"
        : input.workspace.approvalMode === "never"
          ? "bypassPermissions"
          : input.workspace.approvalMode === "untrusted"
            ? "plan"
            : "default";
    args.push("--permission-mode", permission);
    if (input.workspace.networkMode === "restricted")
      args.push("--disallowed-tools", "WebFetch,WebSearch");
    return args;
  },
  encodeInput(value) {
    return JSON.stringify({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: value }] },
    });
  },
  parseLine(line) {
    const event = json(line);
    if (!event)
      return [
        { type: "output.delta", payload: { channel: "stdout", delta: line } },
      ];
    const resumeId = event.session_id;
    const events: Array<{ type: string; payload: any }> = resumeId
      ? [{ type: "runtime.resume", payload: { resumeId } }]
      : [];
    if (event.type === "stream_event" && event.event?.delta?.text)
      events.push({
        type: "output.delta",
        payload: { channel: "answer", delta: event.event.delta.text },
      });
    if (event.type === "assistant" && event.message?.content)
      for (const item of event.message.content) {
        if (item.type === "tool_use" && item.name === "SendUserMessage")
          events.push({
            type: "input.requested",
            payload: {
              requestId: item.id,
              prompt:
                item.input?.message ||
                item.input?.question ||
                "Claude requires input",
              sensitive: Boolean(item.input?.sensitive),
            },
          });
        else if (item.type === "tool_use") {
          events.push({
            type: "tool.activity",
            payload: {
              id: item.id,
              name: item.name,
              status: "running",
              summary: JSON.stringify(item.input || {}).slice(0, 8192),
            },
          });
          if (
            ["Edit", "Write", "NotebookEdit"].includes(item.name) &&
            item.input?.file_path
          )
            events.push({
              type: "workspace.changed",
              payload: { paths: [item.input.file_path] },
            });
        }
      }
    if (event.type === "user" && event.message?.content)
      for (const item of event.message.content)
        if (item.type === "tool_result" && item.tool_use_id)
          events.push({
            type: "tool.activity",
            payload: {
              id: item.tool_use_id,
              name: "claude-tool",
              status: item.is_error ? "failed" : "completed",
              summary: text(item.content).slice(0, 8192),
            },
          });
    if (event.type === "result")
      events.push({
        type: "usage.updated",
        payload: {
          inputTokens: event.usage?.input_tokens || 0,
          cachedInputTokens: event.usage?.cache_read_input_tokens || 0,
          outputTokens: event.usage?.output_tokens || 0,
          estimatedCostUsd: event.total_cost_usd,
          final: true,
        },
      });
    return events;
  },
};
