import { collectGates } from "./context/collectors.ts";
import { currentGraph } from "./context/current-graph.ts";
import { redactSensitiveValue } from "../../server/security/redaction.ts";
import { guardConflict, carryAssessment } from "../../sdd/runtime/context/conflict-check.mjs";
import { currentKnowledge } from "./context/current-knowledge.mjs";
import { reconcileTicketHierarchy } from "../persistence/ticket-hierarchy.ts";
import { executionTransition } from "../../sdd/runtime/workflow/managed-workflow.mjs";
import { PolicyDenial } from "../../sdd/runtime/workflow/policy-denial.mjs";
import { advanceAgentExecution, currentAgentExecution } from "../../sdd/runtime/execution/agent-execution.mjs";
import { hasAgentAssignments, requireAgentContext } from "./context/agent-assignment.mjs";
import { cleanCandidate, executeTicketCheck, parseTicketCheck } from "./ticket-candidate.mjs";
import { collectFeatureKnowledge } from "./context/feature-knowledge.ts";
import { searchTicketKnowledge } from "./context/ticket-knowledge-search.ts";
import { EVIDENCE_KINDS, TICKET_PARENT_TYPES, TICKET_TYPES, requiresTicketParent } from "./ticket-types.ts";
import { addRevisionLink, appendKnowledgeRevision, TICKET_KNOWLEDGE_FIELDS } from "../persistence/ticket-knowledge.ts";
import { validateTicketApproval } from "./ticket-approval.ts";
import { lintExecutionPlan, reviewImpact } from "./ticket-plan.ts";
import { rankTickets, suggestTicketParent } from "./ticket-search.mjs";
import { persistTicketApproval } from "../persistence/ticket-approval.ts";
import {
  findTicket,
  listTickets,
  normalizeTicketRow as boolRow,
  readTicketsBranchHistory,
  readTicketSearchExtras,
  readTicketSearchRelations,
  summarizeTicket,
} from "../persistence/ticket-read.mjs";
import { buildTicketBrief } from "./ticket-brief.ts";
import {
  appendTicketEvent as recordEvent,
  appendTicketRevision as revision,
  persistTicketTransition,
} from "../persistence/ticket-history.ts";
import {
  createTicketVersion,
  excerptText,
  readLatestTicketVersionNumber,
  readPendingFeedback,
} from "../persistence/ticket-versions.ts";
import { replacePlanStepsAndRecalculateProgress, syncPlanSteps } from "../persistence/ticket-plan.ts";
import { detectKind, KINDS } from "./ticket-kind.mjs";
import {
  QUESTION_CATEGORIES,
  SECRET_PATTERNS,
  questionLines,
  lintQuestions,
  parseQuestionSections,
  renderQuestionSections,
  renderQuestionItems,
  questionItems,
} from "./ticket-questions.mjs";
import { writeTransaction } from "../../sdd/persistence/transaction.ts";
import { activeTicketWorkflowRun, executingFeatureTask, invalidateSddReview } from "../../sdd/persistence/workflow-run-repository.ts";
import { checkTicketTddPreflight, requireTicketTdd } from "../../sdd/runtime/execution/ticket-tdd.mjs";
import { managedWorkflowPlan, readFeatureTaskPlan, readIntegratedVerification } from "./managed-ticket-plan.mjs";
import { ticketPlanTdd } from "./ticket-plan-tdd.mjs";
import {
  activePlanStep,
  checkApprovalContext,
  enrollRuntimeWork,
  isRuntimeWork,
  requirePlanningContext,
} from "../../sdd/runtime/context/planning-context.mjs";
import { fail, SddError } from "../../cli/errors.mjs";

import { execFileSync } from "node:child_process";
import { relative, resolve } from "node:path";
import { now, readValue } from "../../workspace/command-values.mjs";
import { workspaceRoot, skillsDir, toPosix } from "../../workspace/paths.mjs";
import { loadWorkspaceConfig } from "../../workspace/engine-config.ts";
import {
  workflowChain,
  workflowFilePath,
  workflowForTicket,
  listWorkflows,
  loadWorkflow,
} from "../../workspace/workflows.mjs";

const STATUSES = ["open", "ready_to_implement", "in_progress", "in_review", "ready_to_deliver", "closed", "hold", "cancelled"];
const STEP_STATUSES = ["pending", "in_progress", "completed", "blocked"];
function normalizeType(type) {
  const value = type || "group";
  if (!TICKET_TYPES.includes(value)) {
    fail(`invalid ticket type: ${value}. Expected one of: ${TICKET_TYPES.join(", ")}`);
  }
  return value;
}

function normalizeKind(value) {
  if (value === undefined || value === null || value === "") return null;
  if (!KINDS.includes(value)) {
    fail(`invalid ticket kind: ${value}. Expected one of: ${KINDS.join(", ")}`);
  }
  return value;
}

function normalizeParentId(value) {
  if (value === undefined || value === null || value === "") return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) fail(`invalid parent id: ${value}`);
  return id;
}

function normalizeProgress(value) {
  if (value === undefined || value === null || value === "") return null;
  const progress = Number(value);
  if (!Number.isInteger(progress) || progress < 0 || progress > 100) fail(`invalid progress percent: ${value}`);
  return progress;
}

function validateParentType(type, parentType) {
  const allowed = TICKET_PARENT_TYPES[type];
  if (!parentType && !requiresTicketParent(type)) return;
  if (!parentType && type === "feature") fail("feature tickets must have a group parent");
  if (parentType && allowed.includes(parentType)) return;
  if (!allowed.length) fail(`${type} tickets must not have a parent`);
  fail(`${type} tickets must be linked under a ${allowed.join(" or ")} ticket`);
}

function validateExecutionPlanOwner(type, plan) {
  if (type !== "task" && plan.trim()) fail("Store the execution plan on a task ticket");
}

function validateParent(db, parentId, type, ownId = null) {
  const seen = new Set([ownId]);
  let ancestor = parentId;
  let parentType = null;
  while (ancestor) {
    if (seen.has(ancestor)) fail("ticket hierarchy cannot contain a cycle");
    seen.add(ancestor);
    const row = db.prepare("SELECT type, parent_id FROM tickets WHERE id = ?").get(ancestor);
    if (!row) fail(`parent ticket not found: ${ancestor}`);
    parentType ??= row.type;
    ancestor = row.parent_id;
  }
  validateParentType(type, parentType);
  return parentId;
}

function normalizeEvidenceKind(value, type) {
  if (!value) return null;
  if (type !== "evidence" || !EVIDENCE_KINDS.includes(value)) {
    fail(`evidence_kind applies to evidence tickets and must be one of: ${EVIDENCE_KINDS.join(", ")}`);
  }
  return value;
}

function gitValue(args) {
  try {
    return (
      execFileSync("git", args, {
        cwd: process.cwd(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

function currentGit() {
  return {
    branch: gitValue(["branch", "--show-current"]),
    head_commit: gitValue(["rev-parse", "HEAD"]),
    remote_url: gitValue(["remote", "get-url", "origin"]),
  };
}

function commitWebUrl(remoteUrl, hash) {
  if (!remoteUrl || !hash) return null;
  const normalized = remoteUrl
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/^ssh:\/\/git@([^/]+)\//, "https://$1/")
    .replace(/\.git$/, "");
  return /^https?:\/\//.test(normalized) ? `${normalized}/commit/${hash}` : null;
}

function normalizeSourceEvidence(value) {
  if (value === undefined) return undefined;
  const raw = readValue(value).trim();
  if (!raw) return [];
  let items;
  try {
    items = JSON.parse(raw);
  } catch {
    fail("source evidence must be a JSON array or @file containing JSON");
  }
  if (!Array.isArray(items)) fail("source evidence must be a JSON array");
  return items.map((item, index) => {
    if (!item || typeof item !== "object") fail(`source evidence item ${index + 1} must be an object`);
    const url = String(item.url || "").trim();
    if (!/^https?:\/\//i.test(url)) fail(`source evidence item ${index + 1} requires an http(s) url`);
    const type = item.type === "image" ? "image" : "link";
    return {
      type,
      url,
      label: String(item.label || "").trim(),
      description: String(item.description || "").trim(),
    };
  });
}

function reportPlanLint(ticket, plan, db) {
  if (ticket.type !== "task" || !String(plan || "").trim()) return;
  const feature = db && ticket.parent_id ? findTicket(db, ticket.parent_id) : undefined;
  const specification = ticket.specification || (feature?.type === "feature" ? feature.specification : "");
  const warnings = lintExecutionPlan({ specification }, plan);
  // Printed on stderr so `--json` and `--quiet` output stay clean while the agent still hears it.
  if (warnings.length) console.error(`execution plan does not match the plan stage yet:\n- ${warnings.join("\n- ")}`);
}

// The workflow, and the stage the ticket is actually sitting at, delivered where every flow already looks: `get`.
function gateStageInChain(name) {
  const collection = listWorkflows();
  return (gate) => {
    for (const workflow of workflowChain(name, collection)) {
      const stage = workflow.nodes.find((node) => node.reachable && node.gate === gate);
      if (stage) return { stage, workflow };
    }
    return null;
  };
}

function ticketGuidance(ticket) {
  if (!ticket.workflow_name) {
    return {
      name: null,
      version: null,
      path: null,
      read: "pnpm sdd workflows",
      reason: "this ticket does not name a workflow; pick the one that matches what the user asked for",
      stage: null,
    };
  }
  const workflow = workflowForTicket(ticket);
  const stageWithGate = gateStageInChain(workflow.name);
  let found = null;
  let reason = "";
  const pending = Array.isArray(ticket.pending_feedback) ? ticket.pending_feedback : [];
  const pendingNote =
    pending.length && !["closed", "cancelled"].includes(ticket.status)
      ? `${pending.length} pending feedback item(s) to address in v${(ticket.plan_version || 0) + 1}: "${excerptText(pending.at(-1).text, 100)}"`
      : "";
  if (ticket.type === "task" && !["closed", "cancelled"].includes(ticket.status)) {
    if (!ticket.user_reviewed) {
      found = stageWithGate("approval") || {
        stage: workflow.nodes.find((node) => node.key === workflow.start) || null,
        workflow,
      };
      const baseReason = String(ticket.execution_plan || "").trim()
        ? "the execution plan is written but not approved"
        : "this task has no execution plan yet";
      reason = pendingNote ? `${baseReason}; ${pendingNote}` : baseReason;
    } else if (!ticket.commits.length && ticket.status !== "ready_to_deliver" && ticket.local_review !== "skipped") {
      found = stageWithGate("local_review");
      const baseReason = "the next gate ahead is the local review; commits and PRs are refused until the user confirms";
      reason = pendingNote ? `${baseReason}; ${pendingNote}` : baseReason;
    } else if (pendingNote) {
      reason = pendingNote;
    }
  }
  const stage = found?.stage || null;
  const owner = found?.workflow || workflow;
  return {
    name: workflow.name,
    version: workflow.version,
    path: workflow.path,
    read: `pnpm sdd workflow ${stage ? owner.name : workflow.name}`,
    reason,
    stage: stage
      ? {
          key: stage.key,
          title: stage.title,
          gate: stage.gate,
          workflow: owner.name,
          instructions: stage.instructions,
        }
      : null,
  };
}

function ticketWithGuidance(db, id) {
  const ticket = requireTicket(db, id);
  return { ...ticket, workflow: ticketGuidance(ticket), local_review_candidate: localReviewCandidate(ticket) };
}

function requireTicket(db, id) {
  const ticket = findTicket(db, id);
  if (!ticket) fail(`ticket not found: ${id}`);
  return ticket;
}

function normalizeLimit(value, fallback = 10, max = 50) {
  if (value === undefined || value === null || value === "") return fallback;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit <= 0) fail(`invalid limit: ${value}`);
  return Math.min(limit, max);
}

function smartSearch(db, args) {
  const query = readValue(args.query || args._[1] || "").trim();
  if (!query) fail("smart-search requires <query> or --query <text|@file>");
  const limit = normalizeLimit(args.limit);
  const parentFor = args.parent_for ? normalizeType(args.parent_for) : null;
  const allowedParentTypes = parentFor ? TICKET_PARENT_TYPES[parentFor] : null;
  if (parentFor && allowedParentTypes.length === 0) fail(`${parentFor} tickets cannot have a parent`);
  if (args.status && !STATUSES.includes(args.status)) {
    fail(`invalid status: ${args.status}. Expected one of: ${STATUSES.join(", ")}`);
  }
  const kindFilter = normalizeKind(args.kind);

  const searchExtras = readTicketSearchExtras(db);
  const enriched = listTickets(db).map((ticket) => {
    const extra = searchExtras.get(ticket.id);
    return extra ? { ...ticket, ...extra } : ticket;
  });
  const scored = rankTickets(enriched, {
    query,
    limit,
    parentFor,
    isEligible(ticket) {
      if (args.type && ticket.type !== normalizeType(args.type)) return false;
      if (kindFilter && ticket.kind !== kindFilter) return false;
      if (args.status && ticket.status !== args.status) return false;
      if (allowedParentTypes && !allowedParentTypes.includes(ticket.type)) return false;
      return true;
    },
  });

  const results = scored.map(({ ticket, score, matched_fields, related_children }) => {
    const relations = readTicketSearchRelations(db, ticket);
    return {
      score,
      matched_fields,
      related_children: related_children.sort((a, b) => b.score - a.score).slice(0, 3),
      ...relations,
    };
  });

  return {
    query,
    kind_detection: detectKind({ title: query }),
    parent_for: parentFor,
    parent_suggestion: suggestTicketParent(results, parentFor),
    results,
  };
}

function createTicket(db, args, bind) {
  if (!args.title) fail("create requires --title");
  const stamp = now();
  const git = currentGit();
  return writeTransaction(db, () => {
    const ticket = createTicketRecord(db, args, stamp, git);
    bind?.(ticket);
    refreshHierarchy(db, ticket.parent_id);
    if (ticket.type !== "task" || process.env.SDD_AGENT_WORKFLOW !== "work") return ticket;
    if (ticket.specification || ticket.execution_plan) fail("Create a draft before loading planning context and drafting its specification");
    enrollRuntimeWork(db, ticket);
    return requireTicket(db, ticket.id);
  });
}

export function ensureFeatureTask(db, featureId, key, args, validate) {
  return writeTransaction(db, () => {
    validate();
    const feature = requireTicket(db, featureId);
    if (feature.type !== "feature" || !feature.specification.trim())
      fail("Write the parent feature specification before decomposing it");
    const sourceId = `${featureId}:${key}`;
    const existing = db.prepare("SELECT id FROM tickets WHERE parent_id = ? AND type = 'task' AND source_type = 'feature_decomposition' AND source_id = ?")
      .get(featureId, sourceId);
    if (existing) {
      const ticket = requireTicket(db, existing.id);
      if (ticket.title !== args.title) fail("Task key already belongs to a differently titled task");
      return ticket;
    }
    const stamp = now();
    const ticket = createTicketRecord(db, { type: "task", parent_id: featureId, title: args.title,
      actor: "agent", source_type: "feature_decomposition", source_id: sourceId }, stamp, currentGit());
    recordEvent(db, ticket.id, "ticket.feature_task_created", {
      feature_ticket_id: featureId,
      feature_revision_id: feature.knowledge_revisions[0]?.revision_id,
      source_plan_revision_id: feature.revisions.findLast((item) => item.kind === "execution_plan")?.id ?? null,
      key,
    }, "runtime");
    enrollRuntimeWork(db, ticket);
    refreshHierarchy(db, featureId);
    return requireTicket(db, ticket.id);
  });
}

function createTicketRecord(db, args, stamp, git) {
  const type = normalizeType(args.type);
  const parentId = validateParent(db, normalizeParentId(args.parent_id), type);
  const rawRequirement = readValue(args.raw_requirement);
  const specification = readValue(args.specification);
  const executionPlan = readValue(args.execution_plan);
  validateExecutionPlanOwner(type, executionPlan);
  const sourceSnapshot = readValue(args.source_snapshot);
  const sourceEvidence = normalizeSourceEvidence(args.source_evidence) || [];
  const workflowName = args.workflow
    ? loadWorkflow(args.workflow).name
    : type === "task"
      ? listWorkflows().default_workflow
      : null;
  let kind = normalizeKind(args.kind);
  let kindSource = kind ? "explicit" : null;
  let kindDetection = null;
  if (!kind && type === "task") {
    kindDetection = detectKind({
      title: args.title,
      body: [rawRequirement, specification, sourceSnapshot].join("\n"),
    });
    if (kindDetection.kind) {
      kind = kindDetection.kind;
      kindSource = "detected";
    }
  }
  const result = db
    .prepare(
      `
    INSERT INTO tickets (
      parent_id, title, raw_requirement, specification, execution_plan, source_type,
      source_id, source_url, source_snapshot, source_evidence, branch, base_commit, type, kind,
      head_commit, pr_url, pr_number, pr_status, pipeline_status, pipeline_url,
      action_items, user_comments, open_questions, workflow_name, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      parentId,
      args.title,
      rawRequirement,
      specification,
      executionPlan,
      args.source_type || null,
      args.source_id || null,
      args.source_url || null,
      sourceSnapshot,
      JSON.stringify(sourceEvidence),
      args.branch || git.branch,
      args.base_commit || git.head_commit,
      type,
      kind,
      args.head_commit || git.head_commit,
      args.pr_url || null,
      args.pr_number || null,
      args.pr_status || null,
      args.pipeline_status || null,
      args.pipeline_url || null,
      readValue(args.action_items),
      readValue(args.user_comments),
      readValue(args.open_questions),
      workflowName,
      stamp,
      stamp,
    );
  const ticketId = Number(result.lastInsertRowid);
  const evidenceKind = normalizeEvidenceKind(args.evidence_kind, type);
  db.prepare("UPDATE tickets SET evidence_kind = ?, candidate_gate_required = ? WHERE id = ?").run(
    evidenceKind,
    Number(type === "task"),
    ticketId,
  );
  appendKnowledgeRevision(db, ticketId, args.actor || "agent", stamp);
  if (specification || executionPlan) {
    const version = createTicketVersion(db, {
      ticketId,
      actor: args.actor || "agent",
      rationale: readValue(args.revision_reason || "").trim(),
      createdAt: stamp,
      feedbackEvents: [],
    });
    if (specification) revision(db, ticketId, "specification", specification, version.id, stamp);
    if (executionPlan) revision(db, ticketId, "execution_plan", executionPlan, version.id, stamp);
  }
  if (executionPlan) syncPlanSteps(db, ticketId, executionPlan);
  recordEvent(
    db,
    ticketId,
    "ticket.created",
    {
      title: args.title,
      type,
      parent_id: parentId,
      kind,
      kind_source: kindSource,
      kind_confidence: kindDetection?.confidence || null,
      description: eventDescription(args),
    },
    args.actor || "agent",
  );
  if (executionPlan) reportPlanLint({ type, specification, parent_id: parentId }, executionPlan, db);
  return requireTicket(db, ticketId);
}

function deleteTicket(db, id, args = {}) {
  const ticket = requireTicket(db, id);
  if (ticket.children.length && !args.cascade) {
    fail(
      `ticket ${ticket.id} has ${ticket.children.length} child ticket(s); re-link them first or pass --cascade to delete the whole subtree`,
    );
  }
  const deleted = [];
  const remove = (current) => {
    for (const child of current.children) remove(requireTicket(db, child.id));
    recordEvent(
      db,
      current.id,
      "ticket.deleted",
      {
        title: current.title,
        type: current.type,
        kind: current.kind,
        status: current.status,
        parent_id: current.parent_id,
        children_deleted: current.children.length,
        description: eventDescription(args),
      },
      args.actor || "agent",
    );
    db.prepare(
      `
      DELETE FROM ticket_revision_links
      WHERE from_revision_id IN (SELECT id FROM ticket_knowledge_revisions WHERE ticket_id = ?)
         OR to_revision_id IN (SELECT id FROM ticket_knowledge_revisions WHERE ticket_id = ?)
    `,
    ).run(current.id, current.id);
    db.prepare("DELETE FROM ticket_knowledge_revisions WHERE ticket_id = ?").run(current.id);
    db.prepare(
      "DELETE FROM ticket_version_reasons WHERE version_id IN (SELECT id FROM ticket_versions WHERE ticket_id = ?)",
    ).run(current.id);
    db.prepare("DELETE FROM ticket_versions WHERE ticket_id = ?").run(current.id);
    db.prepare("DELETE FROM ticket_revisions WHERE ticket_id = ?").run(current.id);
    db.prepare("DELETE FROM ticket_commits WHERE ticket_id = ?").run(current.id);
    db.prepare("DELETE FROM ticket_plan_steps WHERE ticket_id = ?").run(current.id);
    db.prepare("DELETE FROM tickets WHERE id = ?").run(current.id);
    deleted.push(summarizeTicket(current));
  };
  // Events stay as the audit trail for deleted tickets, so bypass the cascade FK only for this removal.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    writeTransaction(db, () => {
      remove(ticket);
      refreshHierarchy(db, ticket.parent_id);
    });
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  return { deleted: true, ticket_id: ticket.id, deleted_tickets: deleted };
}

function normalizeReasonEventIds(value) {
  if (value === undefined || value === null || value === "") return undefined;
  const rawList = Array.isArray(value)
    ? value
    : String(value)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
  const seen = new Set();
  const ids = [];
  for (const item of rawList) {
    const numeric = Number(item);
    if (!Number.isInteger(numeric) || numeric <= 0) {
      fail(`invalid reason event id: ${item}`);
    }
    if (!seen.has(numeric)) {
      seen.add(numeric);
      ids.push(numeric);
    }
  }
  return ids;
}

function updateTicket(db, id, args) {
  return writeTransaction(db, () => {
    const oldParent = requireTicket(db, id).parent_id;
    const ticket = updateTicketRecord(db, id, args);
    refreshHierarchy(db, ticket.id, oldParent);
    return requireTicket(db, id);
  });
}

function updateTicketRecord(db, id, args) {
  const ticket = requireTicket(db, id);
  const fields = {};
  for (const key of [
    "title",
    "raw_requirement",
    "source_type",
    "source_id",
    "source_url",
    "source_snapshot",
    "branch",
    "base_commit",
    "head_commit",
    "pr_url",
    "pr_number",
    "pr_status",
    "pipeline_status",
    "pipeline_url",
    "action_items",
    "user_comments",
    "open_questions",
  ]) {
    if (args[key] !== undefined)
      fields[key] =
        key.endsWith("snapshot") || ["raw_requirement", "action_items", "user_comments", "open_questions"].includes(key)
          ? readValue(args[key])
          : args[key];
  }
  if (args.source_evidence !== undefined)
    fields.source_evidence = JSON.stringify(normalizeSourceEvidence(args.source_evidence));
  if (args.progress_percent !== undefined) fields.progress_percent = normalizeProgress(args.progress_percent);
  if (args.kind !== undefined) fields.kind = normalizeKind(args.kind);
  const nextType = args.type !== undefined ? normalizeType(args.type) : ticket.type;
  if (args.type !== undefined) fields.type = nextType;
  if (nextType === "task" && ticket.type !== "task") fields.candidate_gate_required = 1;
  if (args.parent_id !== undefined || nextType !== ticket.type) {
    const parentId = args.parent_id !== undefined ? normalizeParentId(args.parent_id) : ticket.parent_id;
    fields.parent_id = validateParent(db, parentId, nextType, Number(id));
  }
  if (nextType !== ticket.type) {
    for (const child of ticket.children) validateParentType(child.type, nextType);
  }
  if (args.evidence_kind !== undefined || nextType !== ticket.type) {
    fields.evidence_kind = normalizeEvidenceKind(args.evidence_kind, nextType);
  }
  if (args.specification !== undefined) fields.specification = readValue(args.specification);
  if (args.execution_plan !== undefined) fields.execution_plan = readValue(args.execution_plan);
  if (
    nextType !== ticket.type ||
    (fields.execution_plan !== undefined && fields.execution_plan !== ticket.execution_plan)
  )
    validateExecutionPlanOwner(nextType, fields.execution_plan ?? ticket.execution_plan);

  const revisionReason = readValue(args.revision_reason || "").trim();
  const reasonEventIds = normalizeReasonEventIds(args.reason_event_ids);
  const impact = reviewImpact(ticket, fields);
  const bound = activeTicketWorkflowRun(db, ticket.id);
  const scopeChanged = fields.parent_id !== undefined && fields.parent_id !== ticket.parent_id;
  if ((impact.specChanged || impact.planChanged || scopeChanged || nextType !== ticket.type) && executingFeatureTask(db, ticket.id))
    fail("Reopen the feature integration SDD run before changing this task's scope or plan");
  if (bound && bound.phase !== "sdd" && (impact.specChanged || impact.planChanged || scopeChanged)) {
    fail("Reopen SDD before changing the bound ticket's scope, specification or execution plan");
  }
  let assessment;
  if (
    isRuntimeWork(ticket) &&
    !impact.specChanged &&
    !impact.planChanged &&
    Object.keys(fields).some(
      (key) => !["action_items", "user_comments", "open_questions", "progress_percent"].includes(key),
    )
  ) {
    const intake = !ticket.specification && !ticket.execution_plan && Object.keys(fields).every(
      (key) => ["title", "raw_requirement", "parent_id", "type", "kind", "evidence_kind"].includes(key) || key.startsWith("source_"),
    );
    guardConflict(db, ticket, intake ? "intake" : "metadata");
  }
  const deliveryFields = ["head_commit", "pr_url", "pr_number", "pr_status", "pipeline_status", "pipeline_url"];
  if (isRuntimeWork(ticket) && deliveryFields.some((key) => fields[key] !== undefined))
    fail("Use the reviewed delivery commands for commit, PR or pipeline changes");
  if (fields.progress_percent !== undefined) guardConflict(db, ticket, "progress");
  if (isRuntimeWork(ticket) && nextType !== "task") fail("A runtime work ticket must remain a task");
  if (impact.specChanged || impact.planChanged) {
    if (isRuntimeWork(ticket) && fields.parent_id !== undefined && fields.parent_id !== ticket.parent_id) {
      fail("Change the task scope separately, then reload planning context before changing the plan");
    }
    requirePlanningContext(db, ticket);
    assessment = guardConflict(db, ticket, "write", fields);
  }
  let linkedEvents = [];
  if (impact.specChanged || impact.planChanged) {
    const nextVersion = readLatestTicketVersionNumber(db, Number(id)) + 1;
    if (reasonEventIds !== undefined) {
      linkedEvents = reasonEventIds.map((eventId) => {
        const row = db
          .prepare("SELECT id, type, actor, payload, created_at FROM ticket_events WHERE ticket_id = ? AND id = ?")
          .get(Number(id), eventId);
        if (!row) fail(`reason event not found for ticket ${id}: ${eventId}`);
        let payload = {};
        try {
          payload = JSON.parse(row.payload || "{}");
        } catch {
          payload = {};
        }
        return { ...row, payload };
      });
    } else {
      linkedEvents = readPendingFeedback(db, Number(id)).map((item) => ({
        id: item.event_id,
        type: item.type,
        actor: item.actor,
        text: item.text,
        created_at: item.created_at,
      }));
    }
    if (nextVersion >= 2 && linkedEvents.length === 0 && !revisionReason) {
      fail(
        `creating plan version v${nextVersion} requires a reason: either address pending user feedback or pass revision_reason explaining why the specification or plan changed`,
      );
    }
  }

  const knowledgeChanged = TICKET_KNOWLEDGE_FIELDS.some(
    (field) =>
      Object.hasOwn(fields, field) &&
      fields[field] !== (field === "source_evidence" ? JSON.stringify(ticket[field]) : ticket[field]),
  );
  if (knowledgeChanged) {
    fields.review_verification_event_id = null;
    fields.approved_knowledge_revision_id = null;
  }
  if (impact.invalidatesApproval || knowledgeChanged) {
    fields.user_reviewed = 0;
    fields.approved_revision_id = null;
    // Changing what the task is supposed to do means the next commit carries work nobody has reviewed, so the gate
    // re-arms even after earlier commits. A finished ticket is only bookkeeping, so leave it alone.
    if (impact.resetLocalReview || (knowledgeChanged && ticket.candidate_gate_required))
      fields.local_review = "pending";
  }
  if (Object.keys(fields).length === 0) return ticket;
  if (impact.invalidatesApproval || knowledgeChanged) invalidateSddReview(db, Number(id));

  const stamp = now();
  const actor = args.actor || "agent";
  fields.updated_at = stamp;
  const names = Object.keys(fields);
  db.prepare(`UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(
    ...names.map((name) => fields[name]),
    Number(id),
  );
  if (fields.user_reviewed === 0 && ["ready_to_implement", "in_review", "ready_to_deliver"].includes(ticket.status)) {
    persistTicketTransition(
      db,
      Number(id),
      "open",
      "ticket.status_changed",
      {
        from: ticket.status,
        to: "open",
        reason: "plan_approval_invalidated",
      },
      stamp,
    );
  }
  if (knowledgeChanged) appendKnowledgeRevision(db, Number(id), actor, stamp);
  if (knowledgeChanged && ticket.user_reviewed) {
    recordEvent(db, Number(id), "ticket.approval_invalidated", { reason: "knowledge_revision_changed" }, actor, stamp);
  }
  if (impact.specChanged || impact.planChanged) {
    const version = createTicketVersion(db, {
      ticketId: Number(id),
      actor,
      rationale: revisionReason,
      createdAt: stamp,
      feedbackEvents: linkedEvents,
    });
    const versionPayload = {
      version: version.version,
      version_id: version.id,
      rationale: revisionReason || null,
      reason_event_ids: linkedEvents.map((event) => event.id),
    };
    if (impact.specChanged) {
      revision(db, Number(id), "specification", fields.specification, version.id, stamp);
      recordEvent(db, Number(id), "ticket.spec_updated", versionPayload, actor, stamp);
    }
    if (impact.planChanged) {
      revision(db, Number(id), "execution_plan", fields.execution_plan, version.id, stamp);
      replacePlanStepsAndRecalculateProgress(db, Number(id), fields.execution_plan);
      recordEvent(db, Number(id), "ticket.plan_updated", versionPayload, actor, stamp);
      reportPlanLint(
        {
          type: nextType,
          specification: fields.specification ?? ticket.specification,
          parent_id: fields.parent_id ?? ticket.parent_id,
        },
        fields.execution_plan,
        db,
      );
    }
  }
  if (assessment) carryAssessment(db, requireTicket(db, id), assessment);
  const metadataChanged = names.filter(
    (name) =>
      !["updated_at", "user_reviewed", "approved_revision_id", "specification", "execution_plan"].includes(name),
  );
  if (metadataChanged.length) {
    recordEvent(db, Number(id), "ticket.updated", { fields: metadataChanged }, actor, stamp);
  }
  return requireTicket(db, id);
}

function appendEntry(existing, actor, content) {
  const entry = [`### ${actor} - ${now()}`, "", content.trim()].join("\n");
  return [String(existing || "").trim(), entry].filter(Boolean).join("\n\n");
}

function commentTicket(db, id, args) {
  const ticket = requireTicket(db, id);
  const comment = readValue(args.comment || args.description || "").trim();
  if (!comment) fail("comment requires --comment <text|@file>");
  const actor = args.actor || "user";
  const userComments = appendEntry(ticket.user_comments, actor, comment);
  db.prepare("UPDATE tickets SET user_comments = ?, updated_at = ? WHERE id = ?").run(userComments, now(), Number(id));
  recordEvent(db, Number(id), "ticket.user_commented", { comment }, actor);
  return requireTicket(db, id);
}

function requestPlanChanges(db, id, args = {}) {
  return writeTransaction(db, () => {
    const ticket = requireTicket(db, id);
    const comment = readValue(args.comment || args.description || "").trim();
    if (!comment) fail("request-changes requires --comment <text|@file>");
    const actor = args.actor || "user";
    const stamp = now();
    const fields = {
      user_reviewed: 0,
      approved_revision_id: null,
      updated_at: stamp,
    };
    if (!["closed", "cancelled"].includes(ticket.status) && ticket.local_review !== "pending") {
      fields.local_review = "pending";
    }
    const names = Object.keys(fields);
    db.prepare(`UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(
      ...names.map((name) => fields[name]),
      Number(id),
    );
    if (ticket.user_reviewed) {
      recordEvent(db, Number(id), "ticket.approval_invalidated", { reason: "plan_changes_requested" }, actor, stamp);
    }
    if (["ready_to_implement", "in_review", "ready_to_deliver"].includes(ticket.status)) {
      persistTicketTransition(
        db,
        Number(id),
        "open",
        "ticket.status_changed",
        {
          from: ticket.status,
          to: "open",
          reason: "plan_changes_requested",
        },
        stamp,
      );
    }
    recordEvent(
      db,
      Number(id),
      "ticket.plan_changes_requested",
      {
        comment,
        description: comment,
        previous_approved_revision_id: ticket.approved_revision_id ?? null,
      },
      actor,
      stamp,
    );
    refreshHierarchy(db, ticket.parent_id);
    return requireTicket(db, id);
  });
}

function answerQuestion(db, ticket, parsed, category, args, respondent) {
  if (!QUESTION_CATEGORIES[category])
    fail(`unknown question category: ${category}. Expected one of: ${Object.keys(QUESTION_CATEGORIES).join(", ")}`);
  const section = parsed.sections[category];
  if (!section) fail(`ticket ${ticket.id} has no ${category} questions`);
  const answer = readValue(args.answer).trim();
  if (!answer) fail("answer requires --answer <text|@file>");
  for (const [pattern, label] of SECRET_PATTERNS) {
    if (pattern.test(answer)) fail(`answer contains a ${label}; never put secrets in a ticket answer`);
  }

  const selector = String(args.question || "").trim();
  if (!selector) fail("answer requires --question <number|exact text>");
  const { lines, items } = questionItems(section);
  if (!items.length)
    fail(
      `the ${category} section has no top-level list questions; rewrite each question as its own list item before answering`,
    );
  const position = Number(selector);
  const normalizedSelector = selector
    .replace(/^([-*]|\d+[.)])\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .trim();
  const matches =
    Number.isInteger(position) && position > 0
      ? items[position - 1]
        ? [items[position - 1]]
        : []
      : items.filter((item) => item.text === normalizedSelector);
  if (!matches.length)
    fail(`question not found in ${category}: ${selector}. Use a 1-based question number or its exact text`);
  if (matches.length > 1) fail(`more than one ${category} question matches "${selector}"; use its 1-based number`);
  const item = matches[0];
  if (item.answered) fail(`question ${items.indexOf(item) + 1} in ${category} already has an inline answer`);

  const actor =
    String(respondent || args.actor || "user")
      .replace(/[\r\n]+/g, " ")
      .replace(/[()[\]*_`<>]/g, "")
      .trim() || "user";
  const answerLines = answer.split(/\r?\n/);
  const inline = [
    `  > **Answer (${actor}):**${answerLines[0] ? ` ${answerLines[0]}` : ""}`,
    ...answerLines.slice(1).map((line) => `  > ${line}`),
  ];
  lines.splice(item.index + 1, 0, ...inline);
  parsed.sections[category] = lines.join("\n").trim();
  const rendered = renderQuestionSections(parsed.sections, parsed.unclassified);
  const remaining = questionItems(parsed.sections[category]).items.filter((question) => !question.answered).length;
  db.prepare("UPDATE tickets SET open_questions = ?, updated_at = ? WHERE id = ?").run(
    rendered,
    now(),
    Number(ticket.id),
  );
  recordEvent(
    db,
    Number(ticket.id),
    "ticket.question_answered",
    {
      category,
      audience: QUESTION_CATEGORIES[category].audience,
      question_index: items.indexOf(item) + 1,
      question: item.text,
      answer,
      remaining,
      all_answered: remaining === 0,
      description: eventDescription(args),
    },
    respondent ? args.actor : actor,
  );
  return requireTicket(db, ticket.id);
}

function setOpenQuestions(db, id, args, respondent) {
  return writeTransaction(db, () => setOpenQuestionsRecord(db, id, args, respondent));
}

function setOpenQuestionsRecord(db, id, args, respondent) {
  const ticket = requireTicket(db, id);
  const parsed = parseQuestionSections(ticket.open_questions);
  const category = args.category ? String(args.category).toLowerCase() : "";
  if (args.answer !== undefined) return answerQuestion(db, ticket, parsed, category, args, respondent);
  if (args.clear) {
    if (category && !QUESTION_CATEGORIES[category]) fail(`unknown question category: ${category}`);
    if (category) delete parsed.sections[category];
    const remaining = category ? renderQuestionSections(parsed.sections, parsed.unclassified) : "";
    db.prepare("UPDATE tickets SET open_questions = ?, updated_at = ? WHERE id = ?").run(remaining, now(), Number(id));
    recordEvent(
      db,
      Number(id),
      "ticket.questions_cleared",
      { category: category || "all", description: eventDescription(args) },
      args.actor || "agent",
    );
    return requireTicket(db, id);
  }
  const questions = (readValue(args.questions || args.open_questions || "") || renderQuestionItems(args.items)).trim();
  if (!questions) fail("questions requires --questions <text|@file>");
  if (!category) {
    fail(
      `questions requires --category <${Object.keys(QUESTION_CATEGORIES).join("|")}>. Classify each question by who must answer it: ` +
        Object.entries(QUESTION_CATEGORIES)
          .map(([key, spec]) => `${key} → ${spec.audience} (${spec.about})`)
          .join("; "),
    );
  }
  if (!QUESTION_CATEGORIES[category])
    fail(`unknown question category: ${category}. Expected one of: ${Object.keys(QUESTION_CATEGORIES).join(", ")}`);
  const spec = QUESTION_CATEGORIES[category];
  const lint = lintQuestions(category, questions);
  if (lint.errors.length) {
    fail(`questions for ${category} (${spec.audience}) rejected:\n- ${lint.errors.join("\n- ")}`);
  }
  if (args.dry_run) {
    return {
      ticket_id: Number(id),
      category,
      audience: spec.audience,
      ok: true,
      warnings: lint.warnings,
      questions,
    };
  }
  parsed.sections[category] = questions;
  const rendered = renderQuestionSections(parsed.sections, parsed.unclassified);
  db.prepare(
    "UPDATE tickets SET status = 'hold', auto_closed_from = NULL, open_questions = ?, updated_at = ? WHERE id = ?",
  ).run(rendered, now(), Number(id));
  recordEvent(db, Number(id), "ticket.questions_opened", {
    from: ticket.status,
    to: "hold",
    category,
    audience: spec.audience,
    count:
      questionLines(questions).filter((item) => /^[-*]\s+|^\d+[.)]\s+/.test(item.line)).length ||
      questionLines(questions).length,
    warnings: lint.warnings,
    questions,
    description: eventDescription(args),
  });
  refreshHierarchy(db, ticket.parent_id);
  if (lint.warnings.length && !args.json)
    console.error(`questions recorded with warnings:\n- ${lint.warnings.join("\n- ")}`);
  return requireTicket(db, id);
}

function eventDescription(args = {}) {
  return readValue(args.description || args.note || "");
}

function canAutoCloseTicket(db, id) {
  const ticket = requireTicket(db, id);
  if (ticket.type !== "task" && !ticket.candidate_gate_required) return true;
  try {
    guardConflict(db, ticket, "closed");
    return true;
  } catch (error) {
    if (error instanceof SddError) return false;
    throw error;
  }
}

function refreshHierarchy(db, ...ids) {
  reconcileTicketHierarchy(db, ids, canAutoCloseTicket, now());
}

function transition(db, id, to, eventType = "ticket.status_changed", args = {}, extra = {}) {
  return writeTransaction(db, () => transitionRecord(db, id, to, eventType, args, extra));
}

function transitionRecord(db, id, to, eventType, args, extra) {
  const ticket = requireTicket(db, id);
  if (["in_progress", "ready_to_implement", "in_review", "closed"].includes(to) && executingFeatureTask(db, ticket.id))
    fail("This task's lifecycle is controlled by the feature integration workflow");
  if (to === "closed" && ticket.type === "feature" &&
    ticket.events.some((event) => event.type === "ticket.feature_workflow_bound" && event.actor === "runtime") &&
    ticket.children.some((child) => child.type === "task" && !["closed", "cancelled"].includes(child.status)))
    fail("Feature closure requires completed integration and delivery of its tasks");
  if (["in_review", "closed"].includes(to) && activeTicketWorkflowRun(db, ticket.id)) {
    fail(to === "closed" ? "Workflow closure requires a confirmed merge" : "Workflow review requires a published pull request");
  }
  if (["ready_to_implement", "in_progress", "in_review", "closed", "cancelled"].includes(to)) guardConflict(db, ticket, to);
  if (!STATUSES.includes(to)) fail(`invalid status: ${to}. Expected one of: ${STATUSES.join(", ")}`);
  if (to === "ready_to_deliver") fail("Ready to deliver requires human confirmation of the reviewed candidate");
  if (to === "in_review" && ticket.status === "ready_to_deliver") return ticket;
  if (to === "ready_to_implement" && (ticket.type !== "task" || !ticket.user_reviewed)) {
    fail("Ready to implement requires a task with an approved plan");
  }
  if (to === "in_progress" && isRuntimeWork(ticket) && !ticket.user_reviewed)
    fail("current execution plan is not approved; ask the user to approve it before moving this task");
  persistTicketTransition(
    db,
    Number(id),
    to,
    eventType,
    { from: ticket.status, to, ...extra, description: eventDescription(args) },
    now(),
  );
  db.prepare("UPDATE tickets SET auto_closed_from = NULL WHERE id = ? AND auto_closed_from IS NOT NULL").run(
    Number(id),
  );
  refreshHierarchy(db, ticket.parent_id);
  return requireTicket(db, id);
}

function moveTicket(db, id, to, args = {}, { agent = false } = {}) {
  return writeTransaction(db, () => {
    const ticket = requireTicket(db, id);
    if (!agent && !(to === "in_progress" && args.assignment_token)) {
      return transitionRecord(db, id, to, "ticket.status_changed", args, {});
    }
    if (ticket.type === "task" && to === "in_progress") {
      const workflow = workflowForTicket(ticket);
      const gates = workflow.effective_gates || workflow.gates;
      if ((gates.approval || gates.local_review) && !ticket.user_reviewed)
        fail("current execution plan is not approved; ask the user to approve it before moving this task");
      if (args.workflow) {
        const next = loadWorkflow(args.workflow);
        const nextGates = next.effective_gates || next.gates;
        if (
          (gates.local_review && !nextGates.local_review) ||
          (gates.approval && !nextGates.approval && !nextGates.local_review)
        )
          fail("the requested workflow would remove a required review gate");
      }
      return startTicketRecord(db, id, args);
    }
    if (args.workflow) fail("a workflow can only be selected when starting a task");
    const event = to === "in_review" ? "ticket.review_requested" : to === "closed" ? "ticket.closed" : undefined;
    return transitionRecord(db, id, to, event || "ticket.status_changed", args, {});
  });
}

function moveAgentTicket(db, id, to, args) {
  return moveTicket(db, id, to, args, { agent: true });
}

function approve(db, id, actor = "user", args = {}, confirm) {
  return writeTransaction(db, () => {
    const ticket = requireTicket(db, id);
    if (confirm && !confirm(ticket)) return null;
    checkApprovalContext(db, ticket, args.plan_version);
    guardConflict(db, ticket, "approve");
    if (isRuntimeWork(ticket) && !ticket.specification.trim()) {
      const task = readFeatureTaskPlan(ticket.execution_plan);
      const feature = ticket.parent?.type === "feature" && requireTicket(db, ticket.parent.id);
      const coordinating = readIntegratedVerification(ticket.execution_plan)?.tasks;
      if (!feature?.specification.trim() || (!coordinating && task?.feature_revision_id !== feature.knowledge_revisions[0]?.revision_id))
        fail("Runtime work requires a specification or the current feature specification before approval");
    }
    const validation = validateTicketApproval({
      type: ticket.type,
      executionPlan: ticket.execution_plan,
      planStepCount: ticket.plan_steps.length,
    });
    if (validation) fail(validation);
    const run = activeTicketWorkflowRun(db, ticket.id);
    if (run && run.phase !== "sdd") fail("Reopen SDD before approving a different plan");
    if (run?.phase === "sdd") {
      const { issues } = managedWorkflowPlan(db, ticket, loadWorkspaceConfig(workspaceRoot).config, workspaceRoot);
      if (issues.length) fail("Fix the managed ticket template:\n" + issues.join("\n"));
    } else {
      ticketPlanTdd(ticket.execution_plan);
    }
    persistTicketApproval(db, Number(id), actor, eventDescription(args), now());
    refreshHierarchy(db, ticket.parent_id);
    return requireTicket(db, id);
  });
}

function start(db, id, args = {}) {
  return writeTransaction(db, () => startTicketRecord(db, id, args));
}

function startTicketRecord(db, id, args) {
  const ticket = requireTicket(db, id);
  guardConflict(db, ticket, "start");
  if (ticket.type !== "task") fail("only task tickets can be started for implementation");
  const workflow = args.workflow ? loadWorkflow(args.workflow) : workflowForTicket(ticket);
  if ((workflow.effective_gates || workflow.gates).approval && !ticket.user_reviewed) {
    fail("current execution plan is not approved; ask the user to review and approve it before implementation");
  }
  // The task now follows this workflow; later CLI calls warn when the user changes it or a skill in the UI.
  stampWorkspace(db, id, workflow);
  if (isRuntimeWork(ticket) && !hasAgentAssignments(db, ticket.id))
    fail("Start this task through the agent hooks to acquire an implementation assignment");
  const context = requireAgentContext(db, requireTicket(db, id), args, "implementation");
  advanceAgentExecution(db, context?.execution, "start");
  return transitionRecord(db, id, "in_progress", "ticket.implementation_started", args, {
    workflow_name: workflow.name,
    workflow_version: workflow.version,
  });
}

function updateProgress(db, id, args) {
  return writeTransaction(db, () => {
    const percent = normalizeProgress(args.percent ?? args.progress_percent);
    if (percent === null) fail("progress requires --percent <0-100>");
    const ticket = requireTicket(db, id);
    guardConflict(db, ticket, "progress");
    db.prepare("UPDATE tickets SET progress_percent = ?, updated_at = ? WHERE id = ?").run(percent, now(), Number(id));
    recordEvent(db, Number(id), "ticket.progress_updated", {
      percent,
      note: readValue(args.note || ""),
      description: eventDescription(args),
    });
    refreshHierarchy(db, ticket.parent_id);
    return requireTicket(db, id);
  });
}

function progressLog(db, id, args) {
  return writeTransaction(db, () => progressLogRecord(db, id, args));
}

export function resolveProgressStep(db, ticket, args, session) {
  const selector = String(args.step || "").trim();
  if (!selector) fail("--step-status requires --step <name|number>");
  const numeric = Number(selector);
  const step = ticket.plan_steps.find((item) =>
    Number.isInteger(numeric) ? item.position === numeric : item.title === selector,
  );
  if (!step) fail(`execution plan step not found: ${selector}`);
  if (isRuntimeWork(ticket)) {
    const context = requireAgentContext(db, ticket, args, "implementation", session);
    if (context?.execution.stage !== "implementing")
      fail("Plan step updates require an active implementation assignment");
    if (activePlanStep(ticket)?.id !== step.id)
      throw new PolicyDenial("inactive-step", "Update only the active plan step; resume context after completing it");
  }
  return step;
}

function progressLogRecord(db, id, args) {
  const ticket = requireTicket(db, id);
  const description = eventDescription(args);
  if (!description.trim()) fail("progress-log requires --description <text|@file>");
  let percent = normalizeProgress(args.percent ?? args.progress_percent);
  if (percent !== null || args.step_status !== undefined) guardConflict(db, ticket, "progress-log");
  const fields = { updated_at: now() };
  if (percent !== null) fields.progress_percent = percent;
  const names = Object.keys(fields);
  db.prepare(`UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(
    ...names.map((name) => fields[name]),
    Number(id),
  );
  let stepStatus = null;
  let planStep = null;
  if (args.step_status !== undefined) {
    stepStatus = String(args.step_status);
    if (!STEP_STATUSES.includes(stepStatus))
      fail(`invalid step status: ${stepStatus}. Expected one of: ${STEP_STATUSES.join(", ")}`);
    planStep = resolveProgressStep(db, ticket, args);
    db.prepare("UPDATE ticket_plan_steps SET status = ?, detail = ?, updated_at = ? WHERE id = ?").run(
      stepStatus,
      description,
      now(),
      planStep.id,
    );
    if (percent === null) {
      const counts = db
        .prepare(
          "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed FROM ticket_plan_steps WHERE ticket_id = ?",
        )
        .get(Number(id));
      percent = counts.total ? Math.round((Number(counts.completed || 0) / Number(counts.total)) * 100) : null;
      if (percent !== null) db.prepare("UPDATE tickets SET progress_percent = ? WHERE id = ?").run(percent, Number(id));
    }
  }
  recordEvent(db, Number(id), "ticket.progress_logged", {
    description,
    step: planStep?.title || args.step || "",
    step_position: planStep?.position || null,
    step_status: stepStatus,
    percent,
  });
  refreshHierarchy(db, ticket.parent_id);
  return requireTicket(db, id);
}

export function currentVerification(ticket) {
  const verification = ticket.events.find(
    (event) => event.id === ticket.verification_event_id && event.type === "ticket.verification_recorded",
  );
  const revisionId = ticket.knowledge_revisions[0]?.revision_id;
  const approvalId = ticket.events.findLast((event) => event.type === "ticket.approved")?.id;
  if (
    !approvalId ||
    verification?.payload.approval_event_id !== approvalId ||
    !ticket.user_reviewed ||
    !revisionId ||
    ticket.approved_knowledge_revision_id !== revisionId ||
    verification?.payload.knowledge_revision_id !== revisionId ||
    !verification.payload.passed
  ) {
    return null;
  }
  return verification;
}

function localReviewCandidate(ticket) {
  if (
    ticket.type !== "task" ||
    !ticket.candidate_gate_required ||
    ticket.local_review !== "pending" ||
    ["closed", "cancelled"].includes(ticket.status)
  )
    return null;
  const verification = currentVerification(ticket);
  return verification ? { verification_event_id: verification.id, commit: verification.payload.commit } : null;
}

function verifyTicket(db, id, args) {
  const ticket = requireTicket(db, id);
  guardConflict(db, ticket, "verify");
  const revisionId = ticket.knowledge_revisions[0]?.revision_id;
  if (
    ticket.type !== "task" ||
    !revisionId ||
    !ticket.user_reviewed ||
    ticket.approved_knowledge_revision_id !== revisionId
  ) {
    fail("verification requires a task whose current knowledge revision is approved");
  }
  const approvalId = ticket.events.findLast((event) => event.type === "ticket.approved")?.id;
  const context = requireAgentContext(db, ticket, args, "review");
  if (isRuntimeWork(ticket) && !context) fail("Runtime work verification requires a review assignment");
  if (isRuntimeWork(ticket) && activePlanStep(ticket)) fail("Complete the active plan steps before verification");
  requireTicketTdd(ticket, context);
  if (context?.execution) executionTransition(context.execution, "verified");
  const cwd = context ? resolve(workspaceRoot, context.checkout) : undefined;
  if (context && args.command && JSON.stringify(parseTicketCheck(args.command)) !== context.command) {
    fail("Verification must use the assignment's pinned verifier");
  }
  const env = context?.tdd?.command ? { LANG: "C", TZ: "UTC", CI: "1" } : undefined;
  const result = executeTicketCheck(context?.command ?? args.command, cwd, env);
  if (context && result.commit !== context.head) fail("Git candidate changed before verification");
  return writeTransaction(db, () => {
    const current = requireTicket(db, id);
    guardConflict(db, current, "verified", {}, { assignment: context?.assignmentId, candidate: result.commit });
    if (
      !current.user_reviewed ||
      current.approved_knowledge_revision_id !== revisionId ||
      current.knowledge_revisions[0]?.revision_id !== revisionId ||
      current.events.findLast((event) => event.type === "ticket.approved")?.id !== approvalId
    )
      fail("ticket approval changed during verification");
    const verifiedContext = requireAgentContext(db, current, args, "review");
    requireTicketTdd(current, verifiedContext);
    if (
      context &&
      (verifiedContext?.fingerprint !== context.fingerprint || verifiedContext?.assignmentId !== context.assignmentId)
    ) {
      fail("Agent assignment context changed during verification");
    }
    const stamp = now();
    const eventId = recordEvent(
      db,
      Number(id),
      "ticket.verification_recorded",
      {
        ...result,
        ...(isRuntimeWork(current) && { scope_digest: currentGraph(db, current.id).check.scope_digest }),
        knowledge_revision_id: revisionId,
        approval_event_id: approvalId,
        ...(context ? { assignment_id: context.assignmentId, context_fingerprint: context.fingerprint } : {}),
      },
      args.actor || "agent",
      stamp,
    );
    db.prepare(
      `
      UPDATE tickets SET verification_event_id = ?, review_verification_event_id = NULL,
        status = CASE WHEN status IN ('in_review', 'ready_to_deliver') THEN 'in_progress' ELSE status END,
        local_review = 'pending', updated_at = ? WHERE id = ?
    `,
    ).run(eventId, stamp, Number(id));
    advanceAgentExecution(db, verifiedContext?.execution, result.passed ? "verified" : "failed", eventId);
    return { event_id: eventId, knowledge_revision_id: revisionId, ...result };
  });
}

// Mandatory local user review before commit/PR. Task tickets must reach local_review = confirmed (via the UI
// button or `local-review --status confirmed --actor user`) before commits or PR trace can be recorded.
export function requireVerifiedScope(db, ticket, verification) {
  if (
    verification &&
    isRuntimeWork(ticket) &&
    verification.payload.scope_digest !== currentGraph(db, ticket.id).check.scope_digest
  )
    throw new PolicyDenial("conflict-check-stale", "Graph changed since verification. Verify the current scope again");
}

function requireLocalReview(db, id, args, action) {
  const ticket = requireTicket(db, id);
  guardConflict(db, ticket, action);
  if (ticket.type !== "task" && !ticket.candidate_gate_required) return ticket;
  if (ticket.candidate_gate_required) {
    const verification = currentVerification(ticket);
    requireVerifiedScope(db, ticket, verification);
    if (
      !verification ||
      ticket.status !== "ready_to_deliver" ||
      ticket.local_review !== "confirmed" ||
      ticket.review_verification_event_id !== verification.id
    ) {
      fail(`${action} requires passing verification and confirmed local review for the current revision`);
    }
    const candidate = args.commit_hash || args.head_commit;
    if (candidate !== verification.payload.commit) fail(`${action} requires the reviewed Git commit`);
    return ticket;
  }
  if (ticket.local_review === "confirmed" || ticket.local_review === "skipped") return ticket;
  const flow = workflowForTicket(ticket);
  if (!(flow.effective_gates || flow.gates).local_review) return ticket;
  const reason = typeof args.skip_local_review === "string" ? readValue(args.skip_local_review).trim() : "";
  if (reason) {
    db.prepare("UPDATE tickets SET local_review = 'skipped', updated_at = ? WHERE id = ?").run(now(), Number(id));
    recordEvent(
      db,
      Number(id),
      "ticket.local_review_skipped",
      { action, reason, description: reason },
      args.actor || "agent",
    );
    return requireTicket(db, id);
  }
  fail(
    `${action} requires a confirmed local review (current: ${ticket.local_review}). ` +
      `Request it with \`local-review ${id} --status requested --description "<changed files, verification result, local URL>"\`, ` +
      `stop, and wait for the user to confirm in the UI or with \`local-review ${id} --status confirmed --actor user\`. ` +
      `Pass --skip-local-review "<reason>" only when the user explicitly asked to skip it.`,
  );
}

function reviewReadiness(db, ticket, args, verification) {
  const context = requireAgentContext(db, ticket, args, "review");
  if (!verification) {
    throw new PolicyDenial(
      "verification-required",
      "local review requires passing verification for the current revision",
    );
  }
  if (!context) return null;
  requireTicketTdd(ticket, context);
  if (cleanCandidate(resolve(workspaceRoot, context.checkout)) !== verification.payload.commit) {
    throw new PolicyDenial(
      "candidate-verification-mismatch",
      "Review context requires verification for the current Git candidate",
    );
  }
  if (
    verification.payload.assignment_id !== context.assignmentId ||
    verification.payload.context_fingerprint !== context.fingerprint
  ) {
    throw new PolicyDenial(
      "context-verification-mismatch",
      "Review requires verification for the current assignment context",
    );
  }
  return context;
}

export function checkAssignedTicketAction(db, ticket, args) {
  if (args.action === "deliver") {
    const context = requireAgentContext(db, ticket, args, "review");
    if (!context || context.execution.stage !== "reviewed")
      throw new PolicyDenial("review-required", "Confirm local review first");
    const head = cleanCandidate(resolve(workspaceRoot, context.checkout));
    if (args.commit !== undefined && args.commit !== head) fail("Wrong delivery candidate");
    requireTicketTdd(ticket, context);
    requireLocalReview(db, ticket.id, { commit_hash: head }, "delivery");
    return context;
  }
  if (args.action === "run-tdd") return checkTicketTddPreflight(db, ticket.id, args.assignment_token);
  if (args.action === "request-review") return reviewReadiness(db, ticket, args, currentVerification(ticket));
  const context = requireAgentContext(db, ticket, args, args.action === "verify" ? "review" : "implementation");
  if (context?.execution) executionTransition(context.execution, args.action === "verify" ? "verified" : "start");
  if (context && args.action === "verify") {
    if (isRuntimeWork(ticket) && activePlanStep(ticket)) fail("Complete active plan steps first");
    requireTicketTdd(ticket, context);
    cleanCandidate(resolve(workspaceRoot, context.checkout));
  }
  return context;
}

function localReview(db, id, args) {
  return writeTransaction(db, () => localReviewRecord(db, id, args));
}

function localReviewRecord(db, id, args) {
  const ticket = requireTicket(db, id);
  if (args.status !== "changes_requested") guardConflict(db, ticket, "review-" + args.status);
  if (ticket.type !== "task") fail("local-review applies to task tickets only");
  const status = String(args.status || "");
  if (!["requested", "changes_requested", "confirmed"].includes(status)) {
    fail(`invalid local review status: ${status || "(none)"}. Expected requested, changes_requested, or confirmed`);
  }
  const description = eventDescription(args);
  if (status === "requested" && !description.trim()) {
    fail(
      "local-review --status requested requires --description with the changed files, verification result, and how to review locally",
    );
  }
  const actor = args.actor || (status === "confirmed" || status === "changes_requested" ? "user" : "agent");
  if (["closed", "cancelled", "hold"].includes(ticket.status)) fail("Resume the task before changing its review");
  if (status !== "requested" && actor !== "user") fail("Only the user can decide local review");
  if (status === "confirmed" && (ticket.status !== "in_review" || ticket.local_review !== "requested"))
    fail("Confirm only a pending local review request");
  const nextStatus = { requested: "in_review", confirmed: "ready_to_deliver", changes_requested: "in_progress" }[status];
  const fields = { local_review: status, status: nextStatus, updated_at: now() };
  if (status === "requested") fields.local_review_note = description;
  const verification = currentVerification(ticket);
  if (status !== "changes_requested") requireVerifiedScope(db, ticket, verification);
  if (ticket.candidate_gate_required) {
    if (status === "requested") {
      const context = reviewReadiness(db, ticket, args, verification);
      if (args.verification_event_id != null) {
        if (Number(args.verification_event_id) !== verification.id) {
          fail("local review verification changed; reopen the ticket and review the current candidate");
        }
        if (!localReviewCandidate(ticket)) fail("local review is no longer pending; reopen the ticket");
      }
      if (
        context &&
        ["requested", "confirmed"].includes(ticket.local_review) &&
        ticket.review_verification_event_id === verification.id
      )
        return ticket;
      fields.review_verification_event_id = verification.id;
    } else if (
      ticket.local_review !== "requested" ||
      !verification ||
      ticket.review_verification_event_id !== verification.id ||
      Number(args.verification_event_id) !== verification.id
    ) {
      fail("local review requires a pending request and its exact verification event id");
    }
  }
  advanceAgentExecution(db, currentAgentExecution(db, ticket), status, verification?.id);
  const names = Object.keys(fields);
  db.prepare(`UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(
    ...names.map((name) => fields[name]),
    Number(id),
  );
  recordEvent(
    db,
    Number(id),
    `ticket.local_review_${status}`,
    {
      from: ticket.local_review,
      to: status,
      from_status: ticket.status,
      to_status: nextStatus,
      description,
      ...(verification
        ? {
            verification_event_id: verification.id,
            knowledge_revision_id: verification.payload.knowledge_revision_id,
            commit: verification.payload.commit,
          }
        : {}),
    },
    actor,
  );
  refreshHierarchy(db, ticket.parent_id);
  return requireTicket(db, id);
}

function addCommit(db, id, args) {
  return writeTransaction(db, () => addCommitRecord(db, id, args));
}

function addCommitRecord(db, id, args) {
  if (!args.commit_hash) fail("add-commit requires --commit-hash");
  requireLocalReview(db, id, args, "add-commit");
  const git = currentGit();
  const url = args.url || commitWebUrl(git.remote_url, args.commit_hash);
  db.prepare(
    `
    INSERT INTO ticket_commits(ticket_id, commit_hash, parent_hash, branch, message, author, url, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    Number(id),
    args.commit_hash,
    args.parent_hash || null,
    args.branch || git.branch,
    args.message || null,
    args.author || null,
    url,
    now(),
  );
  db.prepare("UPDATE tickets SET head_commit = ?, updated_at = ? WHERE id = ?").run(
    args.commit_hash,
    now(),
    Number(id),
  );
  recordEvent(db, Number(id), "ticket.commit_added", {
    commit_hash: args.commit_hash,
    url: url || "",
  });
  return requireTicket(db, id);
}

function updatePr(db, id, args) {
  return writeTransaction(db, () => updatePrRecord(db, id, args));
}

function updatePrRecord(db, id, args) {
  const ticket = requireTicket(db, id);
  const candidate = args.head_commit || currentGit().head_commit;
  if (ticket.candidate_gate_required && candidate !== ticket.head_commit) {
    fail("record the reviewed candidate commit before updating its pull request");
  }
  requireLocalReview(db, id, { ...args, head_commit: candidate }, "pr");
  const fields = {};
  for (const key of ["pr_url", "pr_number", "pr_status"]) {
    if (args[key] !== undefined) fields[key] = args[key] || null;
  }
  if (Object.keys(fields).length === 0) fail("pr requires at least one of --pr-url, --pr-number, or --pr-status");
  fields.updated_at = now();
  const names = Object.keys(fields);
  db.prepare(`UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(
    ...names.map((name) => fields[name]),
    Number(id),
  );
  recordEvent(db, Number(id), "ticket.pr_updated", {
    pr_url: fields.pr_url,
    pr_number: fields.pr_number,
    pr_status: fields.pr_status,
    description: eventDescription(args),
  });
  return requireTicket(db, id);
}

function updatePipeline(db, id, args) {
  return writeTransaction(db, () => pipelineRecord(db, id, args));
}
function pipelineRecord(db, id, args) {
  const ticket = requireTicket(db, id);
  if (isRuntimeWork(ticket) && ticket.candidate_gate_required) {
    requireLocalReview(db, id, { head_commit: ticket.head_commit }, "pipeline");
  } else {
    guardConflict(db, ticket, "pipeline");
    if (isRuntimeWork(ticket)) fail("Pipeline requires confirmed local review");
  }
  const fields = {};
  for (const key of ["pipeline_status", "pipeline_url"]) {
    if (args[key] !== undefined) fields[key] = args[key] || null;
  }
  if (Object.keys(fields).length === 0) fail("pipeline requires --pipeline-status or --pipeline-url");
  fields.updated_at = now();
  const names = Object.keys(fields);
  db.prepare(`UPDATE tickets SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(
    ...names.map((name) => fields[name]),
    Number(id),
  );
  recordEvent(db, Number(id), "ticket.pipeline_updated", {
    pipeline_status: fields.pipeline_status,
    pipeline_url: fields.pipeline_url,
    description: eventDescription(args),
  });
  return requireTicket(db, id);
}

function actionLog(db, id, args) {
  requireTicket(db, id);
  const description = eventDescription(args);
  if (!description.trim()) fail("action-log requires --description <text|@file>");
  db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now(), Number(id));
  recordEvent(db, Number(id), "ticket.action_logged", {
    action_type: args.action_type || "",
    status: args.status || "",
    url: args.url || "",
    description,
  });
  return requireTicket(db, id);
}

function ticketEvents(db, id) {
  requireTicket(db, id);
  return db
    .prepare("SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY id")
    .all(Number(id))
    .map((event) => ({ ...event, payload: JSON.parse(event.payload || "{}") }));
}

const ACTIVITY_SELECT = `
  SELECT
    ticket_events.id,
    ticket_events.ticket_id,
    ticket_events.type,
    ticket_events.actor,
    ticket_events.payload,
    ticket_events.created_at,
    tickets.id AS existing_ticket_id,
    tickets.title AS ticket_title,
    tickets.type AS ticket_type,
    tickets.kind AS ticket_kind,
    tickets.status AS ticket_status
  FROM ticket_events
  LEFT JOIN tickets ON tickets.id = ticket_events.ticket_id
`;

function activityEvent(row) {
  const payload = JSON.parse(row.payload || "{}");
  const exists = row.existing_ticket_id !== null && row.existing_ticket_id !== undefined;
  return {
    id: row.id,
    ticket_id: row.ticket_id,
    type: row.type,
    actor: row.actor,
    payload,
    created_at: row.created_at,
    ticket_exists: exists,
    ticket_title: exists ? row.ticket_title : typeof payload.title === "string" ? payload.title : null,
    ticket_type: exists ? row.ticket_type : typeof payload.type === "string" ? payload.type : null,
    ticket_kind: exists ? row.ticket_kind : typeof payload.kind === "string" ? payload.kind : null,
    ticket_status: exists ? row.ticket_status : typeof payload.status === "string" ? payload.status : null,
  };
}

function normalizeCursor(value) {
  if (value === undefined || value === null || value === "") return null;
  const cursor = Number(value);
  if (!Number.isInteger(cursor) || cursor <= 0) fail(`invalid cursor: ${value}`);
  return cursor;
}

function listActivity(db, args = {}) {
  const limit = normalizeLimit(args.limit, 50, 200);
  const before = normalizeCursor(args.before);
  const rows = db
    .prepare(`${ACTIVITY_SELECT} WHERE (? IS NULL OR ticket_events.id < ?) ORDER BY ticket_events.id DESC LIMIT ?`)
    .all(before, before, limit + 1);
  const hasMore = rows.length > limit;
  const events = rows.slice(0, limit).map(activityEvent);
  return {
    events,
    has_more: hasMore,
    next_cursor: hasMore ? events[events.length - 1].id : null,
  };
}

function activityAfter(db, afterId, limit = 200) {
  return db
    .prepare(`${ACTIVITY_SELECT} WHERE ticket_events.id > ? ORDER BY ticket_events.id ASC LIMIT ?`)
    .all(Number(afterId), limit)
    .map(activityEvent);
}

function latestRevision(db) {
  return Number(db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM workspace_revisions").get().id);
}

function revisionLabel(revision) {
  const what = revision.kind === "workflow" ? `workflow ${revision.name}` : `skill ${revision.name}`;
  return `${what} (${revision.change})`;
}

// Revisions a task has not seen: its own workflow, plus every skill, since any skill can be picked at a decision point.
function ticketRevisions(db, ticket) {
  // Revision 0 is a valid stamp: it means the task started before the user had changed anything.
  if (ticket.type !== "task" || ticket.workspace_revision === null || ticket.workspace_revision === undefined)
    return [];
  return db
    .prepare("SELECT * FROM workspace_revisions WHERE id > ? AND actor = 'user' ORDER BY id")
    .all(Number(ticket.workspace_revision))
    .filter((revision) => revision.kind !== "workflow" || revision.name === (ticket.workflow_name || ""));
}

function ticketDrift(db, ticket) {
  const revisions = ticketRevisions(db, ticket);
  if (!revisions.length) return null;
  return {
    ticket_id: ticket.id,
    title: ticket.title,
    status: ticket.status,
    workflow_name: ticket.workflow_name || null,
    workflow_version: ticket.workflow_version || null,
    revisions: revisions.map((revision) => ({
      id: revision.id,
      kind: revision.kind,
      name: revision.name,
      change: revision.change,
      summary: revision.summary,
      created_at: revision.created_at,
    })),
  };
}

function workspaceDrift(db) {
  return db
    .prepare(
      "SELECT * FROM tickets WHERE type = 'task' AND workspace_revision IS NOT NULL AND status IN ('in_progress', 'hold', 'in_review', 'ready_to_deliver') ORDER BY updated_at DESC",
    )
    .all()
    .map((ticket) => ticketDrift(db, boolRow(ticket)))
    .filter(Boolean);
}

function stampWorkspace(db, id, workflow) {
  db.prepare(
    "UPDATE tickets SET workflow_name = ?, workflow_version = ?, workspace_revision = ?, updated_at = ? WHERE id = ?",
  ).run(workflow.name, workflow.version, latestRevision(db), now(), Number(id));
}

function warnWorkspaceDrift(db, id) {
  let drift = null;
  try {
    const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(Number(id));
    if (!ticket) return;
    drift = ticketDrift(db, boolRow(ticket));
  } catch (error) {
    console.error(`[sdd-space] cannot check workspace changes: ${error.message}`);
    return;
  }
  if (!drift) return;
  console.error(
    `[sdd-space] the user changed the workspace since SDD-${Number(id)} started: ${drift.revisions.map(revisionLabel).join("; ")}. ` +
      `Run \`pnpm sdd ticket reload ${Number(id)}\`, read what it prints, and follow the current workflow before continuing.`,
  );
}

function reloadWorkspace(db, id, args = {}) {
  const ticket = requireTicket(db, id);
  if (ticket.type !== "task") fail("reload applies to task tickets");
  const revisions = ticketRevisions(db, ticket);
  const workflow = args.workflow ? loadWorkflow(args.workflow) : workflowForTicket(ticket);
  stampWorkspace(db, id, workflow);
  recordEvent(
    db,
    Number(id),
    "ticket.workspace_reloaded",
    {
      workflow_name: workflow.name,
      workflow_version: workflow.version,
      previous_version: ticket.workflow_version,
      changes: revisions.map(revisionLabel),
      description: eventDescription(args),
    },
    args.actor || "agent",
  );
  return {
    reloaded: true,
    ticket_id: Number(id),
    workflow,
    changes: revisions.map((revision) => ({
      ...revision,
      path:
        revision.kind === "skill"
          ? `${toPosix(relative(workspaceRoot, skillsDir))}/${revision.name}/SKILL.md`
          : toPosix(relative(workspaceRoot, workflowFilePath(revision.name))),
    })),
  };
}

function seedTickets(db) {
  const existing = db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE source_type = 'sample'").get();
  if (existing.count > 0) {
    repairSampleHierarchy(db);
    return listTickets(db).filter((ticket) => ticket.source_type === "sample");
  }
  const samples = [
    {
      title: "Rewrite requirement into implementation specification",
      type: "group",
      status: "open",
      raw_requirement:
        "As a coding agent, I need a raw user request to become a clear implementation spec before planning.",
      specification: `# Objective

Rewrite raw requirements into a predictable Markdown implementation specification.

## Context

Agents need a stable document before they inspect the codebase and prepare an execution plan.

## Requirements

- Store the raw requirement.
- Store the rewritten implementation specification.
- Keep source ticket fields optional.

## Acceptance Criteria

- A ticket can be created without source ticket information.
- The specification is visible on the detail page.

## Constraints

- Use SQLite as the source of truth.

## Out of Scope

- Fetching Jira, Linear, or GitHub issues.`,
      execution_plan: `# Execution Plan

- [ ] Store the raw requirement and the rewritten specification on the ticket.
  - source/backend: add the persistence fields.
- [ ] Show the specification where a person reads the ticket.
  - source/frontend: render it on the detail page.`,
    },
    {
      title: "Approve execution plan before implementation starts",
      type: "feature",
      status: "in_review",
      raw_requirement: "User must review the generated plan before the agent modifies implementation code.",
      specification: `# Objective

Require explicit user approval before implementation starts.

## Context

Agents may prepare tickets freely, but implementation needs a user-reviewed scope.

## Requirements

- Default user_reviewed to false.
- Block start when the plan is not approved.
- Invalidate approval when the plan changes.

## Acceptance Criteria

- Start fails before approval.
- Start succeeds after approval.
- Updating execution_plan resets user_reviewed to false.`,
      execution_plan: `# Execution Plan

- [ ] Refuse to start a ticket whose plan has not been approved.
  - source/backend: enforce the gate in the start command and the API action, and reset approval when the plan changes.
- [ ] Make the approval state something a person can see and act on.
  - source/frontend: show it on the card and the detail page, with an approve action.`,
    },
    {
      title: "Trace implementation commits on each ticket",
      type: "task",
      status: "hold",
      raw_requirement: "Keep enough Git information to understand what was implemented for a ticket.",
      specification: `# Objective

Record branch and commit metadata for implementation traceability.

## Requirements

- Store branch, base commit, and head commit on the ticket.
- Store associated commits with hash, parent, branch, message, author, and timestamp.

## Acceptance Criteria

- Agent can add a commit from CLI.
- Git trace appears in the detail page.`,
      execution_plan: `# Execution Plan

- [ ] Record each implementation commit against its ticket.
  - source/backend: add ticket_commits persistence and the add-commit command.
- [ ] Show the trace on the ticket.
  - source/frontend: render it on the detail page.`,
    },
  ];
  let parentId = null;
  for (const sample of samples) {
    const ticket = createTicket(db, {
      ...sample,
      parent_id: parentId,
      source_type: "sample",
      source_id: sample.type,
    });
    if (sample.status !== "open") {
      transition(db, ticket.id, sample.status);
    }
    parentId = ticket.id;
  }
  return listTickets(db).filter((ticket) => ticket.source_type === "sample");
}

function repairSampleHierarchy(db) {
  const story = db
    .prepare("SELECT id FROM tickets WHERE source_type = 'sample' AND type = 'group' ORDER BY id LIMIT 1")
    .get();
  const useCase = db
    .prepare("SELECT id FROM tickets WHERE source_type = 'sample' AND type = 'feature' ORDER BY id LIMIT 1")
    .get();
  const task = db
    .prepare("SELECT id FROM tickets WHERE source_type = 'sample' AND type = 'task' ORDER BY id LIMIT 1")
    .get();
  if (story && useCase) {
    updateTicket(db, useCase.id, { parent_id: story.id });
  }
  if (useCase && task) {
    updateTicket(db, task.id, { parent_id: useCase.id });
  }
}

function ticketKnowledgeSearch(db, id, args = {}) {
  if (args.view === "current") return currentKnowledge(db, Number(id), args);
  return searchTicketKnowledge(db, Number(id), String(args.query || ""), args);
}

function ticketGraph(db, id) {
  return collectFeatureKnowledge(db, requireTicket(db, id));
}

function ticketBrief(db, id, args = {}) {
  const ticket = ticketWithGuidance(db, id);
  const drift = ticketDrift(db, ticket);
  if (args.view === "current") {
    const graph = currentGraph(db, ticket.id);
    const brief = redactSensitiveValue({
      id: ticket.id,
      title: ticket.title.slice(0, 160),
      revision_id: graph.versions.get(ticket.id),
      gates: collectGates({ ...ticket, workspace_drift: drift }),
      check: graph.check,
      step: activePlanStep(ticket)?.position ?? null,
      approved_revision_id: ticket.approved_knowledge_revision_id,
    });
    const budget = Number(args.max_bytes ?? 4096);
    if (!Number.isInteger(budget) || budget < 1024 || budget > 65536) fail("Invalid brief budget");
    if (Buffer.byteLength(JSON.stringify(brief)) > budget) {
      brief.gates = {
        status: ticket.status,
        pending_feedback_count: brief.gates.pending_feedback.length,
        unanswered_count: brief.gates.unanswered_questions.length,
      };
      brief.omitted = ["gate_details"];
    }
    if (Buffer.byteLength(JSON.stringify(brief)) > budget) fail("Brief exceeds budget");
    return brief;
  }
  return buildTicketBrief(
    db,
    { ...ticket, workspace_drift: drift },
    {
      max_bytes: args.max_bytes !== undefined ? Number(args.max_bytes) : undefined,
      include_siblings: args.include_siblings !== undefined ? Boolean(args.include_siblings) : true,
      include_progress: args.include_progress !== false,
    },
  );
}

function collectBranchTicketIds(db, rootId, depth = 3) {
  const maxDepth = Math.max(1, Math.min(6, Number(depth) || 3));
  const root = db.prepare("SELECT id FROM tickets WHERE id = ?").get(Number(rootId));
  if (!root) fail(`ticket not found: ${rootId}`);
  const visited = new Set([Number(rootId)]);
  const queue = [{ id: Number(rootId), dist: 0 }];
  while (queue.length) {
    const current = queue.shift();
    if (current.dist >= maxDepth) continue;
    const row = db.prepare("SELECT parent_id FROM tickets WHERE id = ?").get(current.id);
    if (row?.parent_id && !visited.has(row.parent_id)) {
      visited.add(row.parent_id);
      queue.push({ id: row.parent_id, dist: current.dist + 1 });
    }
    for (const child of db.prepare("SELECT id FROM tickets WHERE parent_id = ?").all(current.id)) {
      if (!visited.has(child.id)) {
        visited.add(child.id);
        queue.push({ id: child.id, dist: current.dist + 1 });
      }
    }
  }
  return [...visited].sort((a, b) => a - b);
}

function ticketBranchHistory(db, id, args = {}) {
  const branchIds = collectBranchTicketIds(db, id, args.depth);
  const data = readTicketsBranchHistory(db, branchIds);
  const filter = String(args.filter || "all");
  const limit = Math.max(1, Math.min(200, Number(args.limit) || 50));
  const includeSnapshots = Boolean(args.include_snapshots);
  const matchesFilter = (event) => {
    if (filter === "all") return true;
    if (filter === "versions") {
      return ["ticket.spec_updated", "ticket.plan_updated", "ticket.plan_created"].includes(event.type);
    }
    if (filter === "feedback") {
      return [
        "ticket.user_commented",
        "ticket.plan_changes_requested",
        "ticket.user_commented",
        "ticket.question_answered",
        "ticket.questions_opened",
        "ticket.local_review_changes_requested",
      ].includes(event.type);
    }
    if (filter === "decisions") {
      return [
        "ticket.approved",
        "ticket.approval_invalidated",
        "ticket.plan_changes_requested",
        "ticket.user_commented",
        "ticket.local_review_changes_requested",
        "ticket.local_review_confirmed",
        "ticket.spec_updated",
        "ticket.plan_updated",
      ].includes(event.type);
    }
    if (filter === "delivery") {
      return ["ticket.commit_added", "ticket.pr_updated", "ticket.pipeline_updated"].includes(event.type);
    }
    return true;
  };
  const filteredEvents = data.events.filter(matchesFilter);
  const eventsTruncated = filteredEvents.length > limit;
  const tickets = includeSnapshots ? data.tickets : data.tickets.map(({ revisions: _revisions, ...rest }) => rest);
  return {
    feature_knowledge: includeSnapshots ? collectFeatureKnowledge(db, requireTicket(db, id)) : undefined,
    root_ticket_id: Number(id),
    branch_ticket_ids: branchIds,
    filter,
    total_events: filteredEvents.length,
    events_truncated: eventsTruncated,
    tickets,
    events: eventsTruncated ? filteredEvents.slice(-limit) : filteredEvents,
  };
}

function linkRevision(db, id, args = {}) {
  return writeTransaction(db, () => {
    try {
      return addRevisionLink(db, {
        ticketId: Number(id),
        fromId: Number(args.from_revision_id),
        toId: Number(args.to_revision_id),
        type: args.link_type,
        actor: args.actor || "agent",
        stamp: now(),
      });
    } catch (error) {
      fail(error.message);
    }
  });
}

function branchHistory(db, args = {}) {
  const raw = args.ids;
  if (raw === undefined || raw === null || raw === "") return { tickets: [], events: [] };
  const tokens = (Array.isArray(raw) ? raw : String(raw).split(",")).map((item) => String(item).trim()).filter(Boolean);
  const ids = tokens.map((token) => {
    const value = Number(token);
    if (!Number.isInteger(value) || value <= 0) fail(`invalid ticket id in history query: ${token}`);
    return value;
  });
  return readTicketsBranchHistory(db, ids);
}

export {
  STATUSES,
  TICKET_TYPES,
  KINDS,
  detectKind,
  canAutoCloseTicket,
  listTickets,
  branchHistory,
  ticketBrief,
  ticketGraph,
  ticketKnowledgeSearch,
  ticketBranchHistory,
  linkRevision,
  actionLog,
  addCommit,
  verifyTicket,
  approve,
  commentTicket,
  createTicket,
  deleteTicket,
  listActivity,
  activityAfter,
  localReview,
  moveAgentTicket,
  moveTicket,
  progressLog,
  reloadWorkspace,
  requestPlanChanges,
  refreshHierarchy,
  seedTickets,
  setOpenQuestions,
  smartSearch,
  start,
  ticketEvents,
  ticketDrift,
  ticketWithGuidance,
  transition,
  updatePipeline,
  updatePr,
  updateProgress,
  updateTicket,
  warnWorkspaceDrift,
  workspaceDrift,
  latestRevision,
};
