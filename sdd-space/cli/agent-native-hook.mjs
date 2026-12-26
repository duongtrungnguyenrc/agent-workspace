import { readSync } from "node:fs";
import { graphPromptContext, recordAgentNativeEvent, ticketAgentHook } from "../sdd/runtime/agent-runtime.mjs";
import { redactSensitiveValue } from "../server/security/redaction.ts";
import { PolicyDenial } from "../sdd/runtime/workflow/policy-denial.mjs";
import { fail, SddError } from "./errors.mjs";

const lifecycle = new Map([
  ["SessionEnd", "session-end"],
  ["SubagentStart", "subagent-start"],
  ["SubagentStop", "subagent-stop"],
]);

function managedToolAction(name, input) {
  if (name === "mcp__sdd_workspace__ticket_move" && input?.status === "in_progress") return "start-implementation";
  if (name === "mcp__sdd_workspace__ticket_request_review") return "request-review";
  return null;
}

function deny(permissionDecisionReason) {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason } };
}

export function runAgentNativeHook(database, id, { harness, max_bytes }) {
  if (!["claude-code", "codex"].includes(harness)) fail("Unknown coding agent harness");
  const buffer = Buffer.alloc(65537);
  let bytes = 0;
  while (bytes < buffer.length) {
    const read = readSync(0, buffer, bytes, buffer.length - bytes, null);
    if (!read) break;
    bytes += read;
  }
  if (bytes === buffer.length) fail("Native hook event exceeds 65536 bytes");
  let payload;
  try {
    payload = JSON.parse(buffer.subarray(0, bytes).toString("utf8"));
  } catch {
    fail("Native hook expects a JSON event on standard input");
  }
  const name = payload?.hook_event_name;
  const token = process.env.SDD_ASSIGNMENT_TOKEN;
  const session = { harness, id: payload?.session_id };
  if (!id && name !== "UserPromptSubmit") return undefined;
  const db = typeof database === "function" ? database() : database;
  if (name === "UserPromptSubmit" && !id) {
    return {
      hookSpecificOutput: {
        hookEventName: name,
        additionalContext: JSON.stringify(redactSensitiveValue(graphPromptContext(db, payload.prompt))),
      },
    };
  }
  if (lifecycle.has(name)) {
    const event = lifecycle.get(name);
    recordAgentNativeEvent(
      db,
      id,
      token,
      session,
      event === "session-end" ? { event } : { event, child: payload.agent_id },
    );
    return {};
  }
  if (name === "PreToolUse" || name === "PostToolUse") {
    const input = payload.tool_input;
    const action = managedToolAction(payload.tool_name, input);
    if (!action) return {};
    if (input?.id !== Number(id) || (Object.hasOwn(input, "assignment_token") && input.assignment_token !== token)) {
      if (name === "PreToolUse") return deny("Tool ticket and assignment must match the SDD session");
      fail("Native tool observation does not match the SDD session assignment");
    }
    if (name === "PreToolUse") {
      try {
        ticketAgentHook(db, id, { assignment_token: token, event: "before-action", action }, session);
      } catch (error) {
        if (!(error instanceof SddError)) throw error;
        return deny(
          error instanceof PolicyDenial
            ? `SDD policy denied ${action}: ${error.reason}`
            : "SDD preflight rejected the managed action",
        );
      }
    } else {
      recordAgentNativeEvent(db, id, token, session, { event: "after-action", action });
    }
    return {};
  }
  if (name !== "SessionStart" && name !== "UserPromptSubmit") fail("Unsupported native hook event");
  const result = ticketAgentHook(
    db,
    id,
    {
      assignment_token: token,
      event: name === "SessionStart" && payload.source === "startup" ? "step-start" : "step-resume",
      max_bytes: max_bytes ?? 8192,
    },
    payload.session_id === undefined ? undefined : session,
  );
  return { hookSpecificOutput: { hookEventName: name, additionalContext: JSON.stringify(redactSensitiveValue(result)) } };
}
