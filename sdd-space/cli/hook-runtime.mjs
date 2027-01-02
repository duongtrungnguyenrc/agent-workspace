import {
  autoPreflight,
  autoPostflight,
  authorizePreparedChildAction,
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
import { redactSensitiveValue } from "../server/security/redaction.ts";
import { workspaceRoot } from "../workspace/paths.mjs";
import { loadWorkspaceConfig } from "../workspace/engine-config.ts";
import {
  activeTicketWorkflowRun,
  associateWorkflowSession,
  currentWorkflowArtifact,
  forgetWorkflowSession,
  getWorkflowRun,
  recordWorkflowTrace,
  workflowRunForSession,
} from "../sdd/persistence/workflow-run-repository.ts";
import { assertToolAllowed } from "../sdd/runtime/workflow/tool-guardrails.mjs";
import { dispatchLifecycleHook } from "../sdd/runtime/workflow/lifecycle-hooks.mjs";
import { writeTransaction } from "../sdd/persistence/transaction.ts";
import { recordTddToolProgress } from "../sdd/runtime/phases/phase3-tdd.mjs";
import { preparedChildPromptContext } from "../sdd/runtime/phases/parallel-tdd.mjs";
export const openHookDatabase = (path) => {
  loadWorkspaceConfig(workspaceRoot);
  return openWorkspaceDatabase(path, canAutoCloseTicket);
};
function observeWorkflowTool(db, run, event, tool, action, outcome, start) {
  if (!run || !tool || !action) return;
  const step =
    run.ticket_id &&
    db
      .prepare(
        `SELECT id, position, status FROM ticket_plan_steps
    WHERE ticket_id = ? AND status != 'completed' ORDER BY position LIMIT 1`,
      )
      .get(run.ticket_id);
  const tokenUsage = Object.fromEntries(
    ["input_tokens", "output_tokens", "cached_input_tokens"].flatMap((key) => {
      const count = tool.tokenUsage?.[key];
      return Number.isSafeInteger(count) && count >= 0 ? [[key, count]] : [];
    }),
  );
  writeTransaction(db, () => {
    const steps = run.phase === "tdd" ? currentWorkflowArtifact(db, run)?.payload.plan_steps : undefined;
    const stepId = step ? (steps?.[step.position - 1]?.step_id ?? String(step.position)) : null;
    if (
      event === "after-action" &&
      run.phase === "tdd" &&
      run.ticket_id &&
      stepId &&
      ["edit", "verify", "run-tdd", "run_test", "local-commit"].includes(action) &&
      typeof tool.callId === "string" &&
      tool.callId.length > 0 &&
      tool.callId.length <= 200
    ) {
      const recorded = recordTddToolProgress(db, run.ticket_id, run.id, stepId, tool.callId, { tool: action, outcome });
      if (!recorded) return;
      if (action === "edit" && outcome === "ok" && step.status === "pending") {
        db.prepare(
          "UPDATE ticket_plan_steps SET status = 'in_progress', updated_at = datetime('now') WHERE id = ? AND status = 'pending'",
        ).run(step.id);
      }
    }
    recordWorkflowTrace(db, run.id, {
      phase_id: run.phase,
      step_id: stepId,
      ticket_id: run.ticket_id,
      hook_event: event === "before-action" ? "beforeToolCall" : "afterToolCall",
      tool_name: action,
      outcome,
      duration_ms: Math.round(performance.now() - start),
      ...(Object.keys(tokenUsage).length > 0 && { token_usage: tokenUsage }),
    });
  });
}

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
  let run;
  try {
    db = typeof database === "function" ? database() : database;
    if (action === "workflow_control") return format({});
    if (event === "before-action" || event === "after-action") {
      if (automatic || action === "local-commit" || (!id && action === "unclassified_shell")) {
        const child = authorizePreparedChildAction(db, { id, token, tool, classification, action, event });
        if (child) {
          const output = format({});
          recordRuntimeLog(db, start, {
            ...log,
            ticket: child.id,
            outcome: event === "before-action" ? "allowed" : tool.failed ? "error" : "ok",
            output,
          });
          return output;
        }
      }
      const ticketRun = id && activeTicketWorkflowRun(db, Number(id));
      const active = ticketRun || (!token && session?.id && workflowRunForSession(db, session));
      const requested = tool?.input?.run_id;
      if (active && requested && active.id !== requested)
        throw new PolicyDenial("workflow-run-mismatch", "Workflow run does not match this session");
      run = active || (requested && getWorkflowRun(db, requested));
      if (requested && !run) throw new PolicyDenial("workflow-run-not-found", "Workflow run is unavailable");
      if (action === "unclassified_shell") {
        if (run && run.phase !== "tdd") assertToolAllowed(run.phase, action);
        return format({});
      }
      if (run && action) assertToolAllowed(run.phase, action);
    }
    if (event === "session-end" && session?.id) {
      forgetWorkflowSession(db, session);
      releaseLease(db, session);
      if (!id) return format({});
    }
    let injected;
    if (event === "prompt" || (event === "refresh" && prompt !== undefined)) {
      if (!id) {
        const assignment = preparedChildPromptContext(db, prompt);
        if (assignment) return format({ context: assignment });
      }
      const context = continuePrompt(db, session, prompt);
      if (context) return format({ context });
    }
    if (action === "continuation-decision") {
      if (event !== "before-action") return format({});
      decideContinuation(db, session, classification);
      recordRuntimeLog(db, start, { ...log, outcome: "allowed" });
      return format({
        context: {
          next_action:
            classification.decision === "confirm" ? "Retry the identical action." : "Do not retry the declined action.",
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
        if (action === "local-commit") {
          const output = format({ context: injected });
          observeWorkflowTool(db, run, event, tool, action, "allowed", start);
          recordRuntimeLog(db, start, { ...log, outcome: "allowed", output });
          return output;
        }
      } else {
        if (action === "local-commit") {
          observeWorkflowTool(db, run, event, tool, action, tool?.failed ? "error" : "ok", start);
          return format({});
        }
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
      observeWorkflowTool(db, run, event, tool, action, event === "before-action" ? "allowed" : "ok", start);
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
          : latest.type === "ticket.tdd_executed");
      observeWorkflowTool(db, run, event, tool, action, passed ? "ok" : "blocked", start);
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
    observeWorkflowTool(db, run, event, tool, action, result.denial ? "denied" : tool?.failed ? "error" : "ok", start);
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
    if (run && event === "before-action" && error instanceof PolicyDenial)
      observeWorkflowTool(db, run, event, tool, action, "denied", start);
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
  if (event === "prompt" && !id) {
    const active = session?.id && workflowRunForSession(db, session);
    const context = graphPromptContext(db, prompt, active?.id);
    if (context.run_id) {
      if (session?.id) associateWorkflowSession(db, session, context.run_id);
      const hooks = {
        onTraceEvent: (trace) =>
          recordWorkflowTrace(db, context.run_id, {
            ...trace,
            phase_id: context.phase,
            ticket_id: context.ticket_id,
          }),
      };
      dispatchLifecycleHook(hooks, "beforeContextAssemble", {
        artifact_id: context.artifact?.id,
        context_bytes: Buffer.byteLength(JSON.stringify(redactSensitiveValue(context))),
      });
    }
    return { context };
  }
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
