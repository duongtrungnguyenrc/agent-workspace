import { recordRuntimeLog } from "../sdd/persistence/runtime-logs.ts";
import { readSync } from "node:fs";
import { redactSensitiveValue } from "../server/security/redaction.ts";
import { fail } from "./errors.mjs";

const nativeEvents = new Map([
  ["UserPromptSubmit", "prompt"],
  ["SessionStart", "session-start"],
  ["SessionEnd", "session-end"],
  ["SubagentStart", "subagent-start"],
  ["SubagentStop", "subagent-stop"],
  ["PreToolUse", "before-action"],
  ["PostToolUse", "after-action"],
]);

const copilotEvents = new Map([
  ["userPromptTransformed", "prompt"],
  ["sessionStart", "session-start"],
  ["sessionEnd", "session-end"],
  ["preToolUse", "before-action"],
  ["postToolUse", "after-action"],
]);

export const nativeHarnesses = ["claude-code", "codex", "copilot", "antigravity"];

import { classifyManagedAction, shellTool, editTool } from "./managed-action.mjs";
export { classifyManagedAction };

function readNativePayload(limit) {
  const buffer = Buffer.alloc(limit + 1);
  let bytes = 0;
  while (bytes < buffer.length) {
    const read = readSync(0, buffer, bytes, buffer.length - bytes, null);
    if (!read) break;
    bytes += read;
  }
  if (bytes === buffer.length) fail(`Native hook event exceeds ${limit} bytes`);
  try {
    return JSON.parse(buffer.subarray(0, bytes).toString("utf8"));
  } catch {
    fail("Native hook expects a JSON event on standard input");
  }
}

function dispatchRuntimeEvent(database, id, { event, session, source, child, prompt, tool }, token, max_bytes, format) {
  const classification = tool && classifyManagedAction(tool);
  const action =
    classification?.action ??
    (event === "before-action" && shellTool.test(tool?.name) ? "unclassified_shell" : undefined);
  const ticketScoped = ["planning", "write-plan", "conflict", "closed", "in_review"].includes(action);
  const automatic = !id && !ticketScoped && classification?.managed && action !== "human-only";
  // Session-end must reach the runtime even when the session has no active ticket.
  // The runtime uses the harness/session identity to release its lease.
  if (!id && event !== "prompt" && event !== "session-end") {
    if (automatic || ticketScoped) id = classification.ticketId ?? tool.input?.id;
    else if (event !== "before-action" || !action) return undefined;
  }
  if (!event) fail("Unsupported native hook event");

  if (tool && !action) return {};
  const start = performance.now();
  const log = { source: session.harness, event, ticket: Number(id), action };
  if (
    tool &&
    ((classification?.managed &&
      !classification.external &&
      (classification.ticketId ?? tool.input?.id) !== Number(id)) ||
      (classification?.token !== undefined && classification.token !== token) ||
      (Object.hasOwn(tool.input ?? {}, "assignment_token") && tool.input.assignment_token !== token))
  ) {
    const output =
      event === "before-action"
        ? format({ denial: "Tool ticket and assignment must match the SDD session" })
        : undefined;
    recordRuntimeLog(database.open, start, { ...log, outcome: "denied", reason: "assignment-mismatch", output });
    if (output) return output;
    fail("Native tool observation does not match the SDD session assignment");
  }
  if (event === "before-action" && (classification?.managed === false || action === "human-only")) {
    const reason = classification.reason ?? action;
    const output = format({
      denial:
        reason === "compound-command"
          ? "Run managed actions individually so each checkpoint can be checked"
          : action === "human-only"
            ? "Ask the local user to confirm this decision"
            : "Run managed TDD on the review assignment. Use --ticket <id> --phase red for Red or --ticket <id> --red <checkout> --green <checkout> for a full replay.",
    });
    recordRuntimeLog(database.open, start, { ...log, outcome: "denied", reason, output });
    return output;
  }
  const request = {
    id,
    event,
    session,
    source,
    child,
    prompt,
    tool,
    token,
    max_bytes,
    format,
    start,
    log,
    automatic,
    ticketScoped,
    action,
    classification,
  };
  return database.dispatch(request);
}

export function antigravityTool(call) {
  if (call?.name === "call_mcp_tool") {
    const args = call.args;
    if (args?.ServerName !== "sdd_workspace") return null;
    let input = args.Arguments;
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch {
        input = null;
      }
    }
    return { name: `mcp__sdd_workspace__${args.ToolName}`, input };
  }
  if (["write_file", "edit_file"].includes(call?.name) && call.args && Object.hasOwn(call.args, "Path")) {
    const { Path, file_path, path, TargetFile, AbsolutePath } = call.args;
    const conflicting = [file_path, path, TargetFile, AbsolutePath].some((alias) => alias != null && alias !== Path);
    return { name: call.name, input: { ...call.args, file_path: conflicting ? "" : (Path ?? "") } };
  }
  if (shellTool.test(call?.name) || editTool.test(call?.name)) {
    return { name: call.name, input: call.args };
  }
  const prefix = "mcp_sdd_workspace_";
  if (typeof call?.name !== "string" || !call.name.startsWith(prefix)) return null;
  return { name: `mcp__sdd_workspace__${call.name.slice(prefix.length)}`, input: call.args };
}

function runAntigravityHook(database, id, payload, maxBytes) {
  const session = { harness: "antigravity", id: payload?.conversationId };
  const eventName = payload?.hookEventName;
  const dispatch = (event, fields) =>
    dispatchRuntimeEvent(
      database,
      id,
      { event, session, ...fields },
      process.env.SDD_ASSIGNMENT_TOKEN,
      maxBytes,
      antigravityOutput,
    );

  if (eventName === "SessionStart" || eventName === "PreInvocation") {
    if (eventName === "SessionStart") return id ? dispatch("session-start", { source: "startup" }) : {};
    const prompt =
      payload.invocationNum === 0 && typeof payload.lastUserInput === "string" ? payload.lastUserInput : undefined;
    if (id) return dispatch("refresh", { prompt });
    return prompt?.trim() ? dispatch("prompt", { prompt }) : {};
  }

  if (!["PreToolUse", "PostToolUse"].includes(eventName)) return {};
  const before = eventName === "PreToolUse";
  if (!before && payload.error) return {};
  const tool = antigravityTool(payload.toolCall);
  if (!tool) return {};
  tool.callId = payload.toolCall?.id;
  tool.cwd = payload.toolCall?.args?.Cwd ?? payload.toolCall?.args?.WorkingDirectory ?? payload.cwd;
  return dispatch(before ? "before-action" : "after-action", { tool });
}

function antigravityOutput(result) {
  if (result.denial) return { decision: "deny", reason: result.denial };
  if (!result.context) return {};
  const systemMessage = JSON.stringify(redactSensitiveValue(result.context));
  return { injectSteps: [{ systemMessage: { systemMessage } }] };
}

export function runAgentNativeHook(database, id, { harness, event: hookEvent, max_bytes }) {
  if (!nativeHarnesses.includes(harness)) fail("Unknown coding agent harness");
  if (harness === "antigravity")
    return runAntigravityHook(database, id, readNativePayload(10 * 1024 * 1024), max_bytes);
  const copilot = harness === "copilot";
  const payload = readNativePayload(copilot ? 10 * 1024 * 1024 : 65536);
  const name = copilot ? hookEvent : payload?.hook_event_name;
  const event = (copilot ? copilotEvents : nativeEvents).get(name);
  if (copilot && !event) fail("Unsupported Copilot hook event");
  if (copilot && event === "prompt" && typeof payload?.transformedPrompt !== "string") {
    fail("Copilot prompt hook requires transformedPrompt");
  }
  let input = copilot ? payload?.toolArgs : payload?.tool_input;
  if (copilot && typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      input = null;
    }
  }
  const toolName = copilot ? payload?.toolName : payload?.tool_name;
  const normalizedName =
    copilot && toolName?.startsWith("sdd_workspace-")
      ? `mcp__sdd_workspace__${toolName.slice("sdd_workspace-".length)}`
      : toolName;
  return dispatchRuntimeEvent(
    database,
    id,
    {
      event,
      session: { harness, id: copilot ? payload?.sessionId : payload?.session_id },
      source: copilot && payload?.source === "new" ? "startup" : payload?.source,
      child: payload?.agent_id,
      prompt: payload?.prompt ?? payload?.transformedPrompt,
      tool:
        event === "before-action" || event === "after-action"
          ? {
              name: normalizedName,
              input,
              cwd: payload.cwd ?? payload.workingDirectory,
              callId: copilot ? payload.toolCallId : payload.tool_use_id,
              failed: payload.tool_response?.is_error === true,
              tokenUsage: payload.token_usage,
            }
          : undefined,
    },
    process.env.SDD_ASSIGNMENT_TOKEN,
    max_bytes,
    (result) => nativeOutput(result, copilot, name, event, payload),
  );
}

function nativeOutput(result, copilot, name, event, payload) {
  if (result?.denial) {
    if (copilot) return { permissionDecision: "deny", permissionDecisionReason: result.denial };
    return {
      hookSpecificOutput: { hookEventName: name, permissionDecision: "deny", permissionDecisionReason: result.denial },
    };
  }
  if (result?.context) {
    const additionalContext = JSON.stringify(redactSensitiveValue(result.context));
    if (copilot) {
      return event === "prompt"
        ? { modifiedTransformedPrompt: `${payload.transformedPrompt}\n\n${additionalContext}` }
        : { additionalContext };
    }
    return {
      hookSpecificOutput: {
        hookEventName: name,
        additionalContext,
      },
    };
  }
  return result;
}
