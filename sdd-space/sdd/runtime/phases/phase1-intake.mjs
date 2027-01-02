import { realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { fail } from "../../../cli/errors.mjs";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { loadWorkspaceConfig } from "../../../workspace/engine-config.ts";
import { LiteralCommandValue } from "../../../workspace/command-values.mjs";
import { smartSearch, ticketKnowledgeSearch } from "../../../tickets/application/ticket-service.mjs";
import { ticketPlanTdd } from "../../../tickets/application/ticket-plan-tdd.mjs";
import { currentGraph } from "../../../tickets/application/context/current-graph.ts";
import { readCode } from "../../../tickets/application/context/agent-context.mjs";
import { intakeSummary } from "../../contracts/workflow-artifacts.ts";
import { writeTransaction } from "../../persistence/transaction.ts";
import {
  appendWorkflowArtifact,
  currentWorkflowArtifact,
  currentWorkflowGate,
  currentWorkflowReplan,
  getWorkflowRun,
  recordWorkflowTrace,
  transitionWorkflowRun,
} from "../../persistence/workflow-run-repository.ts";
import { allowedToolsForPhase, assertToolAllowed } from "../workflow/tool-guardrails.mjs";
import { dispatchLifecycleHook } from "../workflow/lifecycle-hooks.mjs";
import { discoverTrackedProjects, gitRepositoryRoot, inConfiguredSource } from "../../filesystem/git-delivery.ts";

export function resumeRun(db, run) {
  const artifact = currentWorkflowArtifact(db, run);
  const gate = currentWorkflowGate(db, run);
  const replan = currentWorkflowReplan(db, run);
  const plan =
    run.phase === "tdd" && run.ticket_id
      ? db.prepare("SELECT execution_plan FROM tickets WHERE id = ?").get(run.ticket_id)?.execution_plan
      : null;
  let needsTddInputs = false;
  if (plan !== null) {
    try {
      needsTddInputs = !ticketPlanTdd(plan ?? "")?.command;
    } catch {
      needsTddInputs = true;
    }
  }
  return {
    run_id: run.id,
    phase: run.phase,
    revision: run.revision,
    gate_state: run.gate_state,
    allowed_tools: allowedToolsForPhase(run.phase),
    artifact,
    ...(gate && { gate }),
    ...(needsTddInputs && {
      next_action:
        "Call workflow_run_reopen_sdd with the current revision and add the native command and test inputs to the plan.",
    }),
    ...(replan && {
      replan,
      next_action:
        "Refresh planning context, repair the ticket template, and validate the plan before requesting SDD review.",
    }),
    ...(run.ticket_id && { ticket_id: run.ticket_id }),
  };
}

function checkedRun(db, id) {
  const run = getWorkflowRun(db, id);
  if (!run) fail("Workflow run not found");
  const config = loadWorkspaceConfig(workspaceRoot);
  if (config.config_revision !== run.workspace_config_revision) fail("Workspace configuration changed. Refresh scope.");
  return { run, config: config.config };
}

function hooks(db, run, tool, payload) {
  return {
    beforeToolCall: () => assertToolAllowed(run.phase, tool),
    onTraceEvent: (trace) =>
      recordWorkflowTrace(db, run.id, {
        ...trace,
        phase_id: run.phase,
        ticket_id: run.ticket_id,
        tool_name: tool,
        payload,
      }),
  };
}

function within(root, path) {
  const subpath = relative(root, path);
  return subpath !== ".." && !subpath.startsWith(".." + sep) && !isAbsolute(subpath);
}

function readSource(config, path) {
  if (isAbsolute(path) || path.split(/[\\/]/).some((part) => !part || part === ".." || part === "."))
    fail("Source path must be workspace-relative");
  const root = realpathSync(workspaceRoot);
  const target = resolve(root, path);
  const source = config.sources.find((entry) => within(resolve(root, entry), target));
  if (!source) fail("File is outside configured sources");
  const checkout = gitRepositoryRoot(root, dirname(target));
  if (!inConfiguredSource(config.sources, checkout)) fail("File belongs to a Git root outside configured sources");
  const directory = realpathSync(resolve(root, checkout));
  const snapshot = readCode(relative(directory, target).split(sep).join("/"), checkout, "implementation");
  if (snapshot.checkout !== checkout) fail("The source Git root changed during discovery");
  return {
    path,
    checkout,
    commit: snapshot.head,
    layout: discoverTrackedProjects(root, checkout, snapshot.head),
    content: snapshot.content,
    truncated: snapshot.truncated,
  };
}

function search(db, input) {
  if (input.id) return ticketKnowledgeSearch(db, input.id, { ...input, view: "current" });
  if (input.cursor) fail("A knowledge cursor requires a ticket ID");
  const matches = smartSearch(db, { query: new LiteralCommandValue(input.query), limit: input.limit ?? 5 });
  const heads = matches.results.flatMap(({ ticket }) => {
    const graph = currentGraph(db, ticket.id);
    return graph.heads
      .filter((row) => row.id === ticket.id && !graph.retired.has(row.revision_id))
      .map(({ id, revision_id, title, type }) => ({ id, revision_id, title, type }));
  });
  return { heads, view: "current" };
}

export function intakeRead(db, tool, input) {
  const { run, config } = checkedRun(db, input.run_id);
  try {
    dispatchLifecycleHook(hooks(db, run, tool), "beforeToolCall", {});
    let output;
    let evidence;
    if (tool === "query_engine_state") {
      output = resumeRun(db, run);
      evidence = { revision: run.revision };
    } else if (tool === "query_knowledge_graph") {
      output = search(db, input);
      evidence = {
        refs: output.heads.map((row) => ({
          ticket_id: row.id,
          revision_id: row.revision_id,
          relation: "current",
        })),
        cursor: output.cursor ?? null,
      };
    } else if (tool === "read_code_mcp") {
      output = readSource(config, input.path);
      evidence = {
        path: output.path,
        commit: output.commit,
        summary: "SHA-256 " + createHash("sha256").update(output.content).digest("hex"),
      };
    } else fail("Unknown intake tool");
    dispatchLifecycleHook(hooks(db, run, tool, evidence), "afterToolCall", {});
    return output;
  } catch (error) {
    recordWorkflowTrace(db, run.id, {
      phase_id: run.phase,
      hook_event: "beforeToolCall",
      tool_name: tool,
      outcome: "denied",
      reason: "intake-read-denied",
    });
    throw error;
  }
}

export function finishIntake(db, input) {
  return writeTransaction(db, () => {
    const { run } = checkedRun(db, input.run_id);
    const previous = db
      .prepare("SELECT artifact_id, event_type FROM workflow_run_transitions WHERE run_id = ? AND command_id = ?")
      .get(run.id, input.command_id);
    if (previous?.event_type === "sdd_reopened") fail("Conflicting workflow command ID");
    if (previous)
      return transitionWorkflowRun(db, run.id, input.command_id, input.expected_revision, previous.artifact_id);
    if (run.phase !== "intake") fail("Phase transition requires runtime-verified exit evidence");
    if (run.revision !== input.expected_revision) fail("Workflow run revision is stale");
    const draft = currentWorkflowArtifact(db, run);
    if (!draft || draft.kind !== "intake_summary") fail("Missing intake evidence");
    const pending = draft.payload;
    const intake = pending.intake_id && db.prepare("SELECT * FROM runtime_intakes WHERE id = ?").get(pending.intake_id);
    const pendingChoice = intake && JSON.parse(intake.pending_context);
    const choice = pendingChoice?.group_creation ?? pendingChoice?.standalone;
    if (pending.candidates?.length && !intake?.confirmed_ticket_id && !choice)
      fail("Confirm similar requests before continuing");
    const reads = db
      .prepare(
        `SELECT tool_name, payload_json FROM workflow_run_traces
      WHERE run_id = ? AND phase_id = 'intake' AND hook_event = 'afterToolCall' AND outcome = 'ok' ORDER BY cursor`,
      )
      .all(run.id);
    const evidence = (name) => reads.filter((row) => row.tool_name === name).map((row) => JSON.parse(row.payload_json));
    const graph = evidence("query_knowledge_graph");
    const code = evidence("read_code_mcp");
    if (!evidence("query_engine_state").length || !graph.length || !code.length || graph.at(-1).cursor)
      fail("Missing intake evidence. Complete state lookup, current graph search and scoped code read.");
    const refs = new Map(graph.flatMap((page) => page.refs).map((ref) => [ref.revision_id, ref]));
    const summary = intakeSummary.parse({
      schema_version: 1,
      kind: "intake_summary",
      request_type: "new",
      matched_run_id: null,
      clarification_decisions: intake?.confirmed_ticket_id
        ? [
            {
              question: "Select scope",
              answer: "SDD-" + intake.confirmed_ticket_id,
              actor: "user",
              decided_at: pendingChoice.confirmed_at ?? run.updated_at,
            },
          ]
        : choice
          ? [
              {
                question: "Select scope",
                answer: pendingChoice.group_creation ? "create-group" : "standalone",
                ...choice,
              },
            ]
          : [],
      kg_refs: [...refs.values()],
      code_refs: code,
      open_questions: [],
    });
    const trace = hooks(db, run);
    dispatchLifecycleHook(trace, "beforePhaseTransition", {});
    const artifactId = appendWorkflowArtifact(db, run.id, run.phase, summary.kind, summary, [
      ...summary.kg_refs.map((ref) => "revision:" + ref.revision_id),
      ...code.map((ref) => ref.path),
    ]);
    dispatchLifecycleHook(trace, "onPhaseExit", {});
    const receipt = transitionWorkflowRun(db, run.id, input.command_id, input.expected_revision, artifactId);
    dispatchLifecycleHook(hooks(db, getWorkflowRun(db, run.id)), "onPhaseEnter", {});
    return receipt;
  });
}
