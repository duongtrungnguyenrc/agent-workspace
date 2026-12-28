import { recordRuntimeLog } from "../sdd/persistence/runtime-logs.ts";
import { readSync } from "node:fs";
import { graphPromptContext, recordAgentNativeEvent, ticketAgentHook } from "../sdd/runtime/agent-runtime.mjs";
import { redactSensitiveValue } from "../server/security/redaction.ts";
import { PolicyDenial } from "../sdd/runtime/workflow/policy-denial.mjs";
import { fail, SddError } from "./errors.mjs";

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

export function classifyManagedAction(tool) {
  const { name, input } = tool ?? {};
  if (name === "mcp__sdd_workspace__ticket_move" && input?.status === "in_progress") {
    return { action: "start-implementation", managed: true };
  }
  if (name === "mcp__sdd_workspace__ticket_progress_log" && input?.step_status) {
    return { action: "update-step", managed: true };
  }
  if (name === "mcp__sdd_workspace__ticket_request_review") {
    return { action: "request-review", managed: true };
  }
  if (!/^(shell|shell_command|bash|terminal|run_command|execute_command|local_shell)$/.test(String(name))) return null;
  const command = String(input?.command ?? input?.cmd ?? "").trim();
  const ticketCommand = command.match(
    /(?:^|\s)sdd(?:\.mjs)?\s+ticket\s+(move|progress-log|verify|local-review|review)\s+(\d+)(?:\s|$)/,
  );
  if (ticketCommand) {
    const [, commandName, ticketId] = ticketCommand;
    if (commandName === "move" && /(?:^|\s)--status\s+in_progress(?:\s|$)/.test(command)) {
      return { action: "start-implementation", ticketId: Number(ticketId), managed: true };
    }
    if (commandName === "progress-log" && /(?:^|\s)--step-status\s+\S+/.test(command)) {
      return { action: "update-step", ticketId: Number(ticketId), managed: true };
    }
    if (commandName === "verify") return { action: "verify", ticketId: Number(ticketId), managed: true };
    if (commandName === "local-review" || commandName === "review") {
      return { action: "request-review", ticketId: Number(ticketId), managed: true };
    }
  }
  if (!/(?:^|\s)sdd(?:\.mjs)?\s+tdd-check(?:\s|$)/.test(command)) return null;
  const ticket = command.match(/(?:^|\s)--ticket\s+(\d+)(?:\s|$)/)?.[1];
  if (command.match(/(?:^|\s)--root(?:\s|$)/) || !ticket) {
    return { action: "run-tdd", managed: false, reason: "standalone-tdd" };
  }
  return { action: "run-tdd", ticketId: Number(ticket), managed: true };
}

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
  if (!id && event !== "prompt") return undefined;
  if (!event) fail("Unsupported native hook event");
  const classification = tool && classifyManagedAction(tool);
  const action = classification?.action;
  if (tool && !action) return {};
  const start = performance.now();
  const log = { source: session.harness, event, ticket: Number(id), action };
  if (
    tool &&
    ((classification?.ticketId !== undefined && classification.ticketId !== Number(id)) ||
      (tool.input?.id !== undefined && tool.input.id !== Number(id)) ||
      (Object.hasOwn(tool.input ?? {}, "assignment_token") && tool.input.assignment_token !== token))
  ) {
    const output =
      event === "before-action"
        ? format({ denial: "Tool ticket and assignment must match the SDD session" })
        : undefined;
    recordRuntimeLog(database, start, { ...log, outcome: "denied", reason: "assignment-mismatch", output });
    if (output) return output;
    fail("Native tool observation does not match the SDD session assignment");
  }
  const db = typeof database === "function" ? database() : database;
  try {
    if (classification?.managed === false && event === "before-action") {
      const output = format({
        denial: "Managed runtime TDD requires --ticket <id> and the assigned execution input",
      });
      recordRuntimeLog(db, start, { ...log, action, outcome: "denied", reason: classification.reason, output });
      return output;
    }
    const result = handleEvent(db, id, { event, session, source, child, prompt, tool, action }, token, max_bytes);
    const output = format(result);
    const context = result.context;
    const decision = context?.decision?.action ?? context?.next_action;
    recordRuntimeLog(db, start, {
      ...log,
      ticket: Number(id ?? context?.ticket_id),
      action: action ?? decision,
      outcome: result.denial
        ? "denied"
        : decision === "resolve-conflict"
          ? "blocked"
          : context
            ? "injected"
            : event === "before-action"
              ? "allowed"
              : "ok",
      reason: result.reason,
      output,
    });
    return output;
  } catch (error) {
    recordRuntimeLog(db, start, {
      ...log,
      outcome: error instanceof SddError ? "denied" : "error",
      reason: error instanceof PolicyDenial ? error.reason : undefined,
    });
    throw error;
  }
}

function handleEvent(db, id, { event, session, source, child, prompt, tool, action }, token, max_bytes) {
  if (event === "prompt" && !id) return { context: graphPromptContext(db, prompt) };
  const refresh = () => ({
    context: ticketAgentHook(db, id, { assignment_token: token, event: "step-resume", max_bytes }, session, true),
  });
  switch (event) {
    case "refresh":
      return refresh();
    case "prompt":
    case "session-start":
      return {
        context: ticketAgentHook(
          db,
          id,
          {
            assignment_token: token,
            event: event === "session-start" && source === "startup" ? "step-start" : "step-resume",
            max_bytes,
          },
          session.id === undefined ? undefined : session,
        ),
      };
    case "before-action":
      try {
        ticketAgentHook(
          db,
          id,
          { assignment_token: token, event: "before-action", action, step: tool.input?.step },
          session,
        );
      } catch (error) {
        if (!(error instanceof SddError)) throw error;
        return {
          reason: error instanceof PolicyDenial ? error.reason : "preflight-rejected",
          denial:
            error instanceof PolicyDenial
              ? `SDD policy denied ${action}: ${error.reason}`
              : "SDD preflight rejected the managed action",
        };
      }
      return {};
    case "after-action":
      recordAgentNativeEvent(db, id, token, session, { event, action });
      return ["claude-code", "codex"].includes(session.harness) ? refresh() : {};
    case "session-end":
      recordAgentNativeEvent(db, id, token, session, { event });
      return {};
    default:
      recordAgentNativeEvent(db, id, token, session, { event, child });
      return {};
  }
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
  if (["run_command", "shell", "shell_command", "bash", "terminal", "execute_command", "local_shell"].includes(call?.name)) {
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
    const start = eventName === "SessionStart";
    if (start && !id) return {};
    if (!start && !id && (payload.invocationNum !== 0 || !payload.lastUserInput?.trim())) return {};
    return start
      ? dispatch("session-start", { source: "startup" })
      : id
        ? dispatch("refresh")
        : dispatch("prompt", { prompt: payload.lastUserInput });
  }

  if (!id || !["PreToolUse", "PostToolUse"].includes(eventName)) return {};
  const before = eventName === "PreToolUse";
  if (!before && payload.error) return {};
  const tool = antigravityTool(payload.toolCall);
  if (!tool) return {};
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
  const input = copilot ? payload?.toolArgs : payload?.tool_input;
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
      prompt: payload?.prompt,
      tool: event === "before-action" || event === "after-action" ? { name: normalizedName, input } : undefined,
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
