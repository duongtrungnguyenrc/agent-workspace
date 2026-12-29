import {
  autoPreflight,
  autoPostflight,
  authorizeOperation,
  continuePrompt,
  decideContinuation,
  releaseLease,
} from "../sdd/runtime/automatic-assignment.mjs";
import { graphPromptContext, recordAgentNativeEvent, ticketAgentHook } from "../sdd/runtime/agent-runtime.mjs";
import { PolicyDenial } from "../sdd/runtime/workflow/policy-denial.mjs";
import { openWorkspaceDatabase } from "../sdd/persistence/workspace-database.ts";
import { canAutoCloseTicket, ticketWithGuidance } from "../tickets/application/ticket-service.mjs";
import { requirePlanningContext } from "../sdd/runtime/context/planning-context.mjs";
import { guardConflict } from "../sdd/runtime/context/conflict-check.mjs";
import { recordRuntimeLog } from "../sdd/persistence/runtime-logs.ts";
import { SddError } from "./errors.mjs";
export const openHookDatabase = (path) => openWorkspaceDatabase(path, canAutoCloseTicket);
export function dispatchManagedEvent(
  database,
  {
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
  },
) {
  let db;
  try {
    db = typeof database === "function" ? database() : database;
    if (event === "session-end" && session?.id) {
      releaseLease(db, session);
      if (!id) return format({});
    }
    let injected;
    if (event === "prompt" || (event === "refresh" && prompt !== undefined)) {
      const context = continuePrompt(db, session, prompt);
      if (context) return format({ context });
    }
    if (action === "continuation-decision") {
      if (event !== "before-action") return format({});
      decideContinuation(db, session, classification);
      recordRuntimeLog(db, start, { ...log, outcome: "allowed" });
      return format({
        context: {
          next_action: classification.decision === "confirm" ? "Retry the identical action." : "Do not retry the declined action.",
        },
      });
    }
    if (automatic || action === "local-commit") {
      const request = { id, token, action, session, classification, tool, max_bytes };
      if (event === "before-action") {
        const assigned = autoPreflight(db, request);
        id = log.ticket = assigned.id;
        token = assigned.token;
        injected = assigned.context;
        if (assigned.local || action === "local-commit") {
          const output = format({ context: injected });
          recordRuntimeLog(db, start, { ...log, outcome: "allowed", output });
          return output;
        }
      } else {
        if (action === "local-commit") return format({});
        const assigned = autoPostflight(db, request);
        if (!assigned) return format({});
        id = log.ticket = assigned.id;
        token = assigned.token;
      }
    }
    if (ticketScoped) {
      if (event === "before-action" && (action === "closed" || action === "in_review"))
        guardConflict(db, ticketWithGuidance(db, id), action);
      if (action === "write-plan" && event === "before-action") {
        const ticket = ticketWithGuidance(db, id);
        requirePlanningContext(db, ticket);
        const fields = classification.fields ?? tool.input;
        // @file is resolved by the CLI in its own cwd. Only check the current graph here.
        if (
          !classification.fields ||
          ![fields.specification, fields.execution_plan].some((value) => value?.startsWith("@"))
        )
          guardConflict(db, ticket, "write", fields);
      }
      const output = format({});
      recordRuntimeLog(db, start, { ...log, outcome: event === "before-action" ? "allowed" : "ok", output });
      return output;
    }
    if (action === "run-tdd" && event === "after-action") {
      recordAgentNativeEvent(db, id, token, session, { event, action });
      const context = ticketAgentHook(db, id, { assignment_token: token, event: "step-resume", max_bytes }, session);
      const output = format({ context });
      const latest = ticketWithGuidance(db, id).events.findLast((e) =>
        ["ticket.tdd_started", "ticket.tdd_red", "ticket.tdd_executed"].includes(e.type),
      );
      const passed =
        context.assignment.role === "review" &&
        latest?.payload.assignment_id === context.assignment.id &&
        latest.payload.execution_id === context.execution.id &&
        latest.payload.commit === context.context.code.head &&
        (classification.phase === "red"
          ? latest.type === "ticket.tdd_red" && latest.payload.branch === context.context.code.branch
          : context.next_action === "verify" && latest.type === "ticket.tdd_executed");
      recordRuntimeLog(db, start, {
        ...log,
        outcome: passed ? "ok" : "blocked",
        reason: passed ? undefined : "tdd-required",
        output,
      });
      return output;
    }
    const result = handleEvent(
      db,
      id,
      { event, session, source, child, prompt, tool, action, classification },
      token,
      max_bytes,
    );
    if (automatic && event === "before-action" && !result.denial) {
      authorizeOperation(db, id, session, action);
      if (injected) result.context = injected;
    }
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
    if (event === "before-action")
      return format({
        denial:
          error instanceof PolicyDenial || (automatic && error instanceof SddError)
            ? error.message
            : "Refresh SDD context before retrying the action",
      });
    throw error;
  }
}

function handleEvent(
  db,
  id,
  { event, session, source, child, prompt, tool, action, classification },
  token,
  max_bytes,
) {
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
          {
            assignment_token: token,
            event: "before-action",
            action,
            paths: classification.paths,
            step: classification.step ?? tool.input?.step,
            commit: classification.commit ?? tool.input?.commit_hash ?? tool.input?.head_commit,
          },
          session,
        );
      } catch (error) {
        if (!(error instanceof SddError)) throw error;
        return {
          reason: error instanceof PolicyDenial ? error.reason : "preflight-rejected",
          denial:
            error instanceof PolicyDenial
              ? `SDD policy denied ${action}: ${error.reason}. ${error.message}`
              : `SDD preflight rejected the managed action: ${error.message}`,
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
