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
import { writeTransaction } from "../persistence/transaction.ts";

const id = z.int().positive();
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

export function createWorkspaceMcp(db) {
  const server = new McpServer({ name: "sdd-workspace", version: "0.1.0" });
  const json = (value) => ({ type: "text", text: JSON.stringify(redactSensitiveValue(value)) });

  function register(tool, description, shape, handler, readOnly = false) {
    const schema = z.strictObject(shape);
    server.registerTool(
      tool,
      {
        description,
        inputSchema: schema,
        annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false },
      },
      (raw) => {
        try {
          const input = schema.parse(raw);
          if (Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024)
            throw new SddError("MCP input exceeds its byte limit");
          return { content: [json(handler(input))] };
        } catch (error) {
          if (error instanceof SddError || error instanceof z.ZodError) {
            return { isError: true, content: [json({ error: error.message })] };
          }
          console.error(`[sdd-workspace] ${tool} failed`, error instanceof Error ? error.name : "unknown error");
          return {
            isError: true,
            content: [json({ error: "Workspace operation failed; inspect the MCP process logs." })],
          };
        }
      },
    );
  }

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
  mutation(
    "ticket_knowledge_search",
    "Search ticket revisions and linked knowledge within a byte budget.",
    {
      query: requiredText,
      limit: z.int().min(1).max(100).optional(),
      max_bytes: z.int().min(4096).max(65536).optional(),
    },
    (id, args) => tickets.ticketKnowledgeSearch(db, id, args),
  );
  register(
    "ticket_graph",
    "Read linked feature tickets, exact revisions, evidence, and unresolved contradictions.",
    { id },
    (input) => tickets.ticketGraph(db, input.id),
    true,
  );
  register(
    "ticket_brief",
    "Read budgeted planning context with gates, task revisions, feature evidence, contradictions, and an omission manifest.",
    {
      id,
      max_bytes: z.int().min(4096).max(65536).optional(),
      include_siblings: z.boolean().optional(),
    },
    (input) => tickets.ticketBrief(db, input.id, input),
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
    },
    (input) => tickets.createTicket(db, serviceArgs(input)),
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
    "Change ticket status; starting and completing tasks respects workflow approval and review gates.",
    {
      status,
      description: requiredText,
      workflow: name.optional(),
    },
    (id, args) => tickets.moveAgentTicket(db, id, args.status, args),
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
    },
    (id, args) => {
      if (args.step_status && (!args.step || args.percent !== undefined))
        throw new SddError("Set step and step_status together; omit percent on step updates");
      return writeTransaction(db, () => tickets.progressLog(db, id, args));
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
    { description: requiredText },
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
