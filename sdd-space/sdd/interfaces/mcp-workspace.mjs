import {
  childSnapshotRefs,
  executeParallelTdd,
  integrateParallelTdd,
  prepareParallelTdd,
} from "../runtime/phases/parallel-tdd.mjs";
import { consumeOperation } from "../runtime/automatic-assignment.mjs";
import { recordRuntimeLog } from "../persistence/runtime-logs.ts";
import { PolicyDenial } from "../runtime/workflow/policy-denial.mjs";
import { conflictContext, assessConflict } from "../runtime/context/conflict-check.mjs";
import { EVIDENCE_KINDS } from "../../tickets/application/ticket-types.ts";
import { REVISION_LINK_TYPES } from "../../tickets/persistence/ticket-knowledge.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SddError } from "../../cli/errors.mjs";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import * as tickets from "../../tickets/application/ticket-service.mjs";
import { LiteralCommandValue } from "../../workspace/command-values.mjs";
import { getSkill, listSkills } from "../../workspace/skills.mjs";
import { listWorkflows, loadWorkflow } from "../../workspace/workflows.mjs";
import { loadWorkspaceConfig } from "../../workspace/engine-config.ts";
import { getWorkflowRun } from "../persistence/workflow-run-repository.ts";
import { finishIntake, intakeRead, resumeRun } from "../runtime/phases/phase1-intake.mjs";
import {
  checkSddPlan,
  createWorkflowFeatureTask,
  createWorkflowGroup,
  finishSdd,
  requireParentDecision,
} from "../runtime/phases/phase2-sdd.mjs";
import { finishDelivery } from "../runtime/phases/phase4-deliver.mjs";
import { reopenSdd, reopenSddInput } from "../runtime/phases/reopen-sdd.mjs";
import { finishTdd } from "../runtime/phases/phase3-tdd.mjs";
import { workspaceRoot } from "../../workspace/paths.mjs";
import {
  assignmentContextCategories,
  loadAgentContext,
  moveAgentTicket,
  readAgentEvidence,
  ticketAgentHook,
  ticketAssignmentKnowledge,
  ticketAssignmentSkill,
  ticketAssignmentSource,
} from "../runtime/agent-runtime.mjs";

const id = z.int().positive();
const assignmentToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const contextCategories = z
  .array(z.enum(assignmentContextCategories))
  .min(1)
  .max(assignmentContextCategories.length)
  .optional();
const text = z.string().max(500_000);
const requiredText = text.refine((value) => value.trim().length > 0, "Text is required");
const name = z.string().regex(/^[a-z0-9-]+$/);
const status = z.enum(tickets.STATUSES);
const kind = z.enum(tickets.KINDS);
const type = z.enum(tickets.TICKET_TYPES);
const category = z.enum(["requirement", "design", "technical", "operations"]);
const sourceEvidence = z.array(
  z.strictObject({
    type: z.enum(["image", "link"]),
    url: z.string().regex(/^https?:\/\//i),
    label: text.optional(),
    description: text.optional(),
  }),
);
const fields = {
  title: requiredText.optional(),
  evidence_kind: z.enum(EVIDENCE_KINDS).nullable().optional(),
  kind: kind.nullable().optional(),
  parent_id: id.nullable().optional(),
  raw_requirement: text.optional(),
  specification: text.optional(),
  execution_plan: text.optional(),
  source_type: text.optional(),
  source_id: text.optional(),
  source_url: text.optional(),
  source_snapshot: text.optional(),
  source_evidence: sourceEvidence.optional(),
  branch: text.optional(),
  base_commit: text.optional(),
};
const literalFields = new Set([
  "query",
  "raw_requirement",
  "specification",
  "execution_plan",
  "source_snapshot",
  "description",
  "note",
  "comment",
  "questions",
  "answer",
  "revision_reason",
]);

function serviceArgs(input) {
  const { id: _id, ...args } = input;
  for (const key of Object.keys(args)) {
    if (literalFields.has(key) && typeof args[key] === "string" && args[key].startsWith("@")) {
      args[key] = new LiteralCommandValue(args[key]);
    }
  }
  if (args.source_evidence !== undefined) args.source_evidence = JSON.stringify(args.source_evidence);
  return { ...args, actor: "agent" };
}

export function createWorkspaceMcp(db, binding = null) {
  const server = new McpServer({ name: "sdd-workspace", version: "0.1.0" });
  const json = (value) => ({ type: "text", text: JSON.stringify(redactSensitiveValue(value)) });

  function register(tool, description, shape, handler, readOnly = false) {
    const bound = binding && Object.hasOwn(shape, "assignment_token");
    const schema = z.strictObject(bound ? { ...shape, assignment_token: assignmentToken.optional() } : shape);
    server.registerTool(
      tool,
      {
        description: bound
          ? `${description} Use the assigned ticket ID without providing an assignment token.`
          : description,
        inputSchema: schema,
        annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false },
      },
      async (raw) => {
        const start = performance.now();
        const respond = (output, outcome, reason, ticket = raw.id) => {
          if (process.env.SDD_AGENT_WORKFLOW !== "read-only" && tool.startsWith("ticket_"))
            recordRuntimeLog(db, start, { source: "mcp", event: tool, ticket, outcome, reason, output });
          return output;
        };
        try {
          if (!readOnly && process.env.SDD_AGENT_WORKFLOW === "read-only") {
            throw new SddError("This SDD workspace MCP session is read-only");
          }
          const input = schema.parse(raw);
          if (Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024)
            throw new SddError("MCP input exceeds its byte limit");
          if (input.run_id && process.env.SDD_WORKFLOW_RUN_ID && input.run_id !== process.env.SDD_WORKFLOW_RUN_ID)
            throw new SddError("Workflow run does not match this session");
          if (input.run_id && binding && getWorkflowRun(db, input.run_id)?.ticket_id !== binding.id)
            throw new SddError("Workflow run does not match the workspace session assignment");
          if (binding && tool.startsWith("ticket_conflict_") && input.id !== binding.id)
            throw new SddError("Conflict ticket must match the assignment");
          if (bound) {
            if (
              input.id !== binding.id ||
              (input.assignment_token !== undefined && input.assignment_token !== binding.token)
            ) {
              throw new SddError("MCP request does not match the workspace session assignment");
            }
            input.assignment_token = binding.token;
          }
          if (!binding && !input.assignment_token) {
            const operation =
              tool === "ticket_move" && input.status === "in_progress"
                ? "start-implementation"
                : tool === "ticket_progress_log" && input.step_status
                  ? "update-step"
                  : tool === "ticket_request_review"
                    ? "request-review"
                    : undefined;
            if (operation) input.assignment_token = consumeOperation(db, input.id, operation);
          }
          const output = await handler(input);
          const blocked = output?.check?.state ?? output?.context?.knowledge?.check?.state;
          const compact =
            process.env.SDD_AGENT_CONTEXT === "current" &&
            ["ticket_progress_log", "ticket_move", "ticket_update"].includes(tool);
          const body = compact
            ? {
                id: output.id,
                status: output.status,
                revision_id: output.knowledge_revisions?.[0]?.revision_id,
                progress: output.progress_percent,
              }
            : output;
          return respond(
            { content: [json(body)] },
            blocked && blocked !== "clear" ? "blocked" : "ok",
            blocked !== "clear" ? blocked : undefined,
            input.id ?? output?.id,
          );
        } catch (error) {
          const rejected = error instanceof SddError || error instanceof z.ZodError || Boolean(error?.workspaceConfig);
          if (!rejected)
            console.error(`[sdd-workspace] ${tool} failed`, error instanceof Error ? error.name : "unknown error");
          const message =
            error?.workspaceConfig ||
            (rejected ? error.message : "Workspace operation failed; inspect the MCP process logs.");
          const feedback =
            error instanceof PolicyDenial &&
            ["group-confirmation-required", "conflict-unresolved"].includes(error.reason)
              ? { allowed: false, code: error.reason, message, required_action: "ask_user" }
              : { error: message };
          return respond(
            { isError: true, content: [json(feedback)] },
            rejected ? "denied" : "error",
            error instanceof PolicyDenial ? error.reason : undefined,
          );
        }
      },
    );
  }
  register(
    "workspace_config_get",
    "Read the active workspace configuration, source scope and approval settings.",
    {},
    () => loadWorkspaceConfig(workspaceRoot),
    true,
  );
  register(
    "workflow_run_get",
    "Read a durable workflow run checkpoint and its current phase.",
    { run_id: z.string().uuid() },
    (input) => {
      const run = getWorkflowRun(db, input.run_id);
      return run ? { ...run, ...resumeRun(db, run) } : null;
    },
    true,
  );
  register(
    "workflow_run_transition",
    "Advance the run when the runtime verifies phase evidence and the configured review gate.",
    {
      run_id: z.string().uuid(),
      command_id: requiredText,
      expected_revision: z.int().positive(),
    },
    (input) => {
      const run = getWorkflowRun(db, input.run_id);
      const replay = db
        .prepare("SELECT 1 FROM workflow_run_transitions WHERE run_id = ? AND command_id = ?")
        .get(input.run_id, input.command_id);
      if (!replay && run?.phase === "sdd") return finishSdd(db, input);
      if (!replay && run?.phase === "tdd") return finishTdd(db, input);
      if (!replay && run?.phase === "deliver") return finishDelivery(db, input);
      return finishIntake(db, input);
    },
  );
  const run_id = z.string().uuid();
  register(
    "workflow_run_reopen_sdd",
    "Return a TDD run to SDD to revise its scope or verification plan. Existing work stays on the ticket.",
    reopenSddInput.shape,
    (input) => reopenSdd(db, input),
  );
  register(
    "workflow_plan_validate",
    "List missing or inconsistent managed ticket template fields before review.",
    { run_id },
    (input) => checkSddPlan(db, input.run_id),
    true,
  );
  const parallelRun = { run_id, expected_revision: z.int().positive() };
  register(
    "workflow_parallel_prepare",
    "Prepare isolated worktrees and step contexts for ready parallel plan steps.",
    parallelRun,
    (input) => prepareParallelTdd(db, input),
  );
  register(
    "workflow_parallel_execute",
    "Launch ready independent steps with the configured harness worker and integrate its scoped commits.",
    parallelRun,
    (input) => executeParallelTdd(db, input),
  );
  register(
    "workflow_parallel_integrate",
    "Integrate a clean child commit within the planned write scope. Provide Red and Green snapshot commits for a subproject task.",
    {
      ...parallelRun,
      step_id: requiredText,
      commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      snapshots: childSnapshotRefs.optional(),
    },
    (input) => integrateParallelTdd(db, input),
  );
  register(
    "query_engine_state",
    "Read the current workflow run state during Intake.",
    { run_id },
    (input) => intakeRead(db, "query_engine_state", input),
    true,
  );
  register(
    "query_knowledge_graph",
    "Search current knowledge. Continue a ticket search with the returned cursor.",
    {
      run_id,
      query: requiredText,
      id: id.optional(),
      view: z.literal("current").optional(),
      cursor: z.string().max(160).optional(),
      limit: z.int().min(1).max(20).optional(),
    },
    (input) => intakeRead(db, "query_knowledge_graph", input),
    true,
  );
  register(
    "read_code_mcp",
    "Read a workspace-relative source file during Intake.",
    { run_id, path: requiredText },
    (input) => intakeRead(db, "read_code_mcp", input),
    true,
  );

  function readTicket(id) {
    const result = tickets.ticketWithGuidance(db, id);
    if (result.workflow) {
      const workflow = result.workflow.stage?.workflow || result.workflow.name;
      result.workflow.read = workflow
        ? `workspace_workflow_get({ name: ${JSON.stringify(workflow)} })`
        : "workspace_workflow_list({})";
    }
    return { ...result, workspace_drift: tickets.ticketDrift(db, result) };
  }

  function mutation(tool, description, shape, handler) {
    register(tool, description, { id, ...shape }, (input) => handler(input.id, serviceArgs(input)));
  }

  register(
    "ticket_list",
    "List workspace tickets (summary metadata, versions, and feedback counts), optionally filtered by type or status.",
    {
      type: type.optional(),
      status: status.optional(),
      offset: z.int().nonnegative().default(0),
      limit: z.int().min(1).max(100).default(50),
    },
    (input) =>
      tickets
        .listTickets(db)
        .filter(
          (ticket) => (!input.type || ticket.type === input.type) && (!input.status || ticket.status === input.status),
        )
        .slice(input.offset, input.offset + input.limit)
        .map(
          ({
            raw_requirement: _raw,
            specification: _spec,
            execution_plan: _plan,
            source_snapshot: _snap,
            user_comments: _comments,
            open_questions: _questions,
            ...summary
          }) => summary,
        ),
    true,
  );
  const projection = { view: z.enum(["current", "history"]).optional(), cursor: z.string().max(160).optional() };
  const view = (input) => input.view ?? (process.env.SDD_AGENT_CONTEXT === "current" ? "current" : "history");
  register(
    "ticket_knowledge_search",
    "Use view=current for relevant heads and mandatory scope check. Repeat inputs with cursor for more.",
    {
      id,
      ...projection,
      query: requiredText,
      limit: z.int().min(1).max(100).optional(),
      max_bytes: z.int().min(4096).max(65536).optional(),
    },
    (input) => tickets.ticketKnowledgeSearch(db, input.id, { ...input, view: view(input) }),
    true,
  );
  const conflictKey = { conflict_id: id, scope_digest: z.string().length(64) };
  register(
    "ticket_conflict_context",
    "Read both sides. Repeat with next_offset until null before assessing impact.",
    { id, ...conflictKey, offset: z.int().nonnegative().optional() },
    (input) => conflictContext(db, input.id, input),
  );
  register(
    "ticket_conflict_assess",
    "Submit conflict impact for local review, or compare the exact proposed specification and execution_plan with every planning constraint.",
    {
      id,
      conflict_id: id.optional(),
      scope_digest: z.string().length(64).optional(),
      impact: requiredText.optional(),
      specification: text.optional(),
      execution_plan: text.optional(),
      checks: z
        .array(
          z.strictObject({
            revision_id: id,
            field: requiredText,
            quote: requiredText,
            proposal_quote: requiredText,
            outcome: z.enum(["compatible", "conflict", "uncertain"]),
            reason: requiredText,
          }),
        )
        .optional(),
    },
    (input) => assessConflict(db, input.id, input),
  );
  register(
    "ticket_graph",
    "Read linked feature tickets, exact revisions, evidence, and unresolved contradictions.",
    { id },
    (input) => tickets.ticketGraph(db, input.id),
    true,
  );
  register(
    "ticket_planning_context",
    "Load graph and tracked source context for planning. While planning_evidence.complete is false, repeat the same inputs with after_event_id set to the last event_id. Join document text by revision_id in offset order, then parse JSON.",
    {
      id,
      query: z.string().min(1).max(1000),
      path: requiredText,
      checkout: requiredText.optional(),
      after_event_id: id.optional(),
    },
    (input) => loadAgentContext(db, input.id, { ...input, role: "planning" }),
  );
  register(
    "ticket_agent_context",
    "Query linked ticket knowledge with live tracked source for an implementation or review step.",
    {
      id,
      query: z.string().min(1).max(1000),
      path: requiredText,
      checkout: requiredText.optional(),
      role: z.enum(["implementation", "review"]),
    },
    (input) => loadAgentContext(db, input.id, input),
    true,
  );
  register(
    "ticket_agent_evidence",
    "Read the current approval's execution, verification, checkpoints, transitions, and preflight policy denials.",
    { id },
    (input) => readAgentEvidence(db, input.id),
    true,
  );
  register(
    "ticket_agent_hook",
    "Start or resume a scoped agent assignment and record the returned context checkpoint.",
    {
      id,
      assignment_token: assignmentToken,
      event: z.enum(["step-start", "step-resume", "before-action"]),
      max_bytes: z.int().min(1024).max(32768).optional(),
      categories: contextCategories,
      action: z.enum(["start-implementation", "run-tdd", "verify", "request-review"]).optional(),
    },
    (input) => ticketAgentHook(db, input.id, input),
  );
  register(
    "ticket_assignment_context",
    "Load and checkpoint the current context for an assigned agent.",
    {
      id,
      assignment_token: assignmentToken,
      max_bytes: z.int().min(1024).max(32768).optional(),
      categories: contextCategories,
    },
    (input) => loadAgentContext(db, input.id, input),
  );
  register(
    "ticket_assignment_source",
    "Read scoped tracked source and record managed delivery metadata without refreshing the checkpoint.",
    { id, assignment_token: assignmentToken, path: requiredText, max_bytes: z.int().min(512).max(32768).optional() },
    (input) => ticketAssignmentSource(db, input.id, input),
  );
  register(
    "ticket_assignment_knowledge",
    "Search linked ticket knowledge within the assignment budget and record delivered revisions without refreshing the checkpoint.",
    {
      id,
      assignment_token: assignmentToken,
      ...projection,
      query: z.string().min(1).max(1000),
      max_bytes: z.int().min(1024).max(32768).optional(),
    },
    (input) => ticketAssignmentKnowledge(db, input.id, { ...input, view: view(input) }),
  );
  register(
    "ticket_assignment_skill",
    "Read one allowed skill document and record delivery metadata without changing the execution checkpoint.",
    { id, assignment_token: assignmentToken, name: requiredText },
    (input) => ticketAssignmentSkill(db, input.id, input),
  );
  register(
    "ticket_brief",
    "Read budgeted planning context with gates, task revisions, feature evidence, contradictions, and an omission manifest.",
    {
      id,
      max_bytes: z.int().min(4096).max(65536).optional(),
      view: projection.view,
      include_siblings: z.boolean().optional(),
    },
    (input) => tickets.ticketBrief(db, input.id, { ...input, view: view(input) }),
    true,
  );
  register(
    "ticket_branch_history",
    "Read chronological lifetime history across a ticket's connected ancestor/descendant branch.",
    {
      id,
      depth: z.int().min(1).max(6).optional(),
      filter: z.enum(["all", "decisions", "versions", "feedback", "delivery"]).optional(),
      limit: z.int().min(1).max(200).optional(),
      include_snapshots: z.boolean().optional(),
    },
    (input) => tickets.ticketBranchHistory(db, input.id, input),
    true,
  );
  register(
    "ticket_get",
    "Read a ticket, its plan, plan_history with decision reasons, pending_feedback, related tickets, and workflow guidance. Defaults to compact revisions and recent events; pass include_full_revisions=true for full historical blobs.",
    {
      id,
      include_full_revisions: z.boolean().default(false),
      events_limit: z.int().min(1).max(200).default(30),
    },
    (input) => {
      const full = readTicket(input.id);
      const totalEvents = full.events.length;
      const eventsTruncated = totalEvents > input.events_limit;
      const latestByKind = new Set();
      const compactRevisions = input.include_full_revisions
        ? full.revisions
        : [...full.revisions]
            .reverse()
            .map((rev) => {
              const keep = !latestByKind.has(rev.kind);
              latestByKind.add(rev.kind);
              if (keep) return rev;
              const { content, ...rest } = rev;
              return {
                ...rest,
                content_omitted: true,
                content_bytes: Buffer.byteLength(String(content || ""), "utf8"),
              };
            })
            .reverse();
      return {
        ...full,
        revisions: compactRevisions,
        knowledge_revisions: input.include_full_revisions
          ? full.knowledge_revisions
          : full.knowledge_revisions.map((revision) => {
              if (revision.current) return revision;
              const { snapshot: _snapshot, ...citation } = revision;
              return { ...citation, snapshot_omitted: true };
            }),
        events: eventsTruncated ? full.events.slice(-input.events_limit) : full.events,
        total_events: totalEvents,
        events_truncated: eventsTruncated,
      };
    },
    true,
  );
  register(
    "ticket_search",
    "Search tickets and suggest a parent and task kind.",
    {
      query: requiredText,
      type: type.optional(),
      kind: kind.optional(),
      status: status.optional(),
      parent_for: z.enum(["task", "feature"]).optional(),
      limit: z.int().min(1).max(50).optional(),
    },
    (input) => tickets.smartSearch(db, serviceArgs(input)),
    true,
  );
  register(
    "ticket_activity",
    "Read the workspace activity feed.",
    { limit: z.int().min(1).max(200).optional(), before: id.optional() },
    (input) => tickets.listActivity(db, input),
    true,
  );
  register(
    "ticket_create",
    "Create a group, feature, task, requirement, decision or evidence ticket. Text fields contain literal text, not paths.",
    {
      ...fields,
      title: requiredText,
      type,
      run_id: run_id.optional(),
      task_key: z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/)
        .optional(),
    },
    (input) => {
      const selectedRun = process.env.SDD_WORKFLOW_RUN_ID || input.run_id;
      if (input.run_id && input.run_id !== selectedRun) throw new SddError("Workflow run does not match this session");
      if (input.task_key) {
        if (input.type !== "task" || !selectedRun)
          throw new SddError("A decomposition key requires a task in a bound feature workflow");
        if (input.execution_plan || input.specification)
          throw new SddError("Create a draft and load planning context before writing its plan");
        return createWorkflowFeatureTask(db, { ...input, run_id: selectedRun });
      }
      const run = selectedRun ? requireParentDecision(db, selectedRun, input.parent_id) : null;
      return tickets.createTicket(
        db,
        serviceArgs(input),
        run &&
          ((ticket) => {
            requireParentDecision(db, run.id, input.parent_id);
            const result = db
              .prepare("UPDATE workflow_runs SET ticket_id = ? WHERE id = ? AND ticket_id IS NULL")
              .run(ticket.id, run.id);
            if (result.changes !== 1) throw new SddError("Workflow run already has a ticket");
          }),
      );
    },
  );
  register(
    "workflow_group_create",
    "Create the group selected by the user for this SDD workflow.",
    { run_id, title: requiredText },
    (input) => createWorkflowGroup(db, input),
  );
  mutation(
    "link_epic_group",
    "Link a task or feature to a confirmed group before continuing SDD.",
    { group_id: id, run_id },
    (ticketId, args) => {
      requireParentDecision(db, args.run_id, args.group_id, ticketId);
      return tickets.updateTicket(db, ticketId, { parent_id: args.group_id });
    },
  );
  mutation(
    "ticket_link_revision",
    "Create a typed relationship between two exact ticket knowledge revisions.",
    { from_revision_id: id, to_revision_id: id, link_type: z.enum(REVISION_LINK_TYPES) },
    (id, args) => tickets.linkRevision(db, id, args),
  );
  mutation(
    "ticket_update",
    "Update ticket metadata, specification or execution plan. Spec/plan edits create a new numbered version, auto-link pending feedback, invalidate approval, and require revision_reason for v2+ when no pending feedback exists.",
    {
      ...fields,
      type: type.optional(),
      revision_reason: text.optional(),
      reason_event_ids: z.array(id).optional(),
    },
    (id, args) => tickets.updateTicket(db, id, args),
  );
  mutation(
    "ticket_move",
    "Change ticket status. A user request to move to in_review or closed suffices for status only. Implementation and Git delivery retain their own checks.",
    {
      status,
      description: requiredText,
      workflow: name.optional(),
      assignment_token: assignmentToken.optional(),
    },
    (id, args) => moveAgentTicket(db, id, args.status, args),
  );
  mutation("ticket_comment", "Append an agent comment to the ticket.", { comment: requiredText }, (id, args) =>
    tickets.commentTicket(db, id, args),
  );
  mutation(
    "ticket_progress_log",
    "Record execution progress and optionally update one plan step.",
    {
      description: requiredText,
      step: z.union([id, requiredText]).optional(),
      step_status: z.enum(["pending", "in_progress", "completed", "blocked"]).optional(),
      percent: z.int().min(0).max(100).optional(),
      assignment_token: assignmentToken.optional(),
    },
    (id, args) => {
      if (args.step_status && (!args.step || args.percent !== undefined))
        throw new SddError("Set step and step_status together; omit percent on step updates");
      return tickets.progressLog(db, id, args);
    },
  );
  register(
    "ticket_questions",
    "Validate or record blocking questions for one audience. Recording moves the ticket to hold.",
    {
      id,
      category,
      questions: requiredText,
      description: text.optional(),
      dry_run: z.boolean().optional(),
    },
    (input) => tickets.setOpenQuestions(db, input.id, serviceArgs(input)),
  );
  mutation(
    "ticket_answer_question",
    "Record a supplied stakeholder answer, with its actual attribution.",
    {
      category,
      question: z.union([id, requiredText]),
      answer: requiredText,
      respondent: requiredText,
      description: text.optional(),
    },
    (id, { respondent, ...args }) => tickets.setOpenQuestions(db, id, args, respondent),
  );
  mutation(
    "ticket_request_review",
    "Request human local review and share the returned review_path in the workspace UI with the reviewer. This tool cannot confirm or skip review.",
    { description: requiredText, assignment_token: assignmentToken.optional() },
    (id, args) => ({
      ...tickets.localReview(db, id, { ...args, status: "requested" }),
      review_path: `/tickets/${id}`,
    }),
  );
  mutation(
    "ticket_add_commit",
    "Record a commit after the required human local review.",
    {
      commit_hash: requiredText,
      parent_hash: text.optional(),
      url: text.optional(),
      branch: text.optional(),
      message: text.optional(),
      author: text.optional(),
    },
    (id, args) => tickets.addCommit(db, id, args),
  );
  mutation(
    "ticket_pr",
    "Record pull request details after the required human local review.",
    {
      head_commit: text.optional(),
      pr_url: text.optional(),
      pr_number: id.optional(),
      pr_status: text.optional(),
      description: requiredText,
    },
    (id, args) => tickets.updatePr(db, id, args),
  );
  mutation(
    "ticket_pipeline",
    "Record pipeline status or URL.",
    {
      pipeline_status: text.optional(),
      pipeline_url: text.optional(),
      description: requiredText,
    },
    (id, args) => tickets.updatePipeline(db, id, args),
  );
  mutation(
    "ticket_action_log",
    "Record a provider or integration action and its outcome.",
    {
      action_type: requiredText,
      status: requiredText,
      url: text.optional(),
      description: requiredText,
    },
    (id, args) => tickets.actionLog(db, id, args),
  );
  register(
    "ticket_reload",
    "Reload workflow and skill changes made by the user.",
    { id, description: text.optional() },
    (input) => tickets.reloadWorkspace(db, input.id, serviceArgs(input)),
  );

  register("workspace_workflow_list", "List the configured workspace workflows.", {}, () => listWorkflows(), true);
  register(
    "workspace_workflow_get",
    "Read the full workflow, including stages, links and gates.",
    { name: name.optional() },
    (input) => loadWorkflow(input.name),
    true,
  );
  register(
    "workspace_skill_list",
    "List installed skills or resolve a project capability.",
    {
      capability: name.optional(),
      source_type: text.optional(),
      project: text.optional(),
      provider: name.optional(),
    },
    (input) => listSkills(input),
    true,
  );
  register(
    "workspace_skill_get",
    "Read an installed skill and its reference documents.",
    { name },
    (input) => getSkill(input.name),
    true,
  );
  return server;
}
