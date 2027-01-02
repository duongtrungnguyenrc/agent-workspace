import { lstatSync, realpathSync } from "node:fs";
import { testInputFingerprint } from "../../../sdd/filesystem/tdd-execution.ts";
import { hasTicketTdd } from "../../../sdd/runtime/execution/ticket-tdd.mjs";
import { currentKnowledge } from "./current-knowledge.mjs";
import { guardConflict } from "../../../sdd/runtime/context/conflict-check.mjs";
import { boundedAgentContext } from "../../../sdd/runtime/context/agent-context-budget.mjs";
import {
  parseAssignmentContextCategories,
  projectAssignmentContext,
} from "../../../sdd/runtime/context/assignment-context.mjs";
import {
  recordContextDelivery,
  recordKnowledgeDelivery,
  recordSkillDelivery,
  recordSourceDelivery,
} from "../../../sdd/runtime/context/context-delivery.mjs";
import { readAssignmentSkill } from "../../../sdd/runtime/context/assignment-skill.mjs";
import { nextWorkflowAction, workflowContextCategories } from "../../../sdd/runtime/workflow/managed-workflow.mjs";
import { PolicyDenial } from "../../../sdd/runtime/workflow/policy-denial.mjs";
import {
  checkpointAgentExecution,
  currentAgentExecution,
  openAgentExecution,
} from "../../../sdd/runtime/execution/agent-execution.mjs";
import { createHash, randomBytes } from "node:crypto";
import { relative, resolve, sep } from "node:path";
import { fail } from "../../../cli/errors.mjs";
import { writeTransaction } from "../../../sdd/persistence/transaction.ts";
import {
  findExecutionCheckpoint,
  findExecutionSession,
  insertNativeEvent,
  insertPolicyViolation,
  saveExecutionSession,
} from "../../../sdd/persistence/execution-repository.mjs";
import { projectCapabilityBindings } from "../../../workspace/skill-capabilities.mjs";
import { workspaceRoot } from "../../../workspace/paths.mjs";
import { activeTicketWorkflowRun, ticketWorkflowCheckout } from "../../../sdd/persistence/workflow-run-repository.ts";
import { ticketPlanTdd } from "../ticket-plan-tdd.mjs";
import { workflowForTicket } from "../../../workspace/workflows.mjs";
import { parseTicketCheck } from "../ticket-candidate.mjs";
import { planStepInstructions } from "../ticket-plan.ts";
import { checkAssignedTicketAction, resolveProgressStep, ticketGraph, ticketWithGuidance } from "../ticket-service.mjs";
import { redactSensitiveValue } from "../../../server/security/redaction.ts";
import { contextGit, readCode, ticketAgentContext, validateAgentContextQuery } from "./agent-context.mjs";
import { searchTicketKnowledge } from "./ticket-knowledge-search.ts";
import { activePlanStep, isRuntimeWork } from "../../../sdd/runtime/context/planning-context.mjs";

const providers = {
  "project-knowledge": "ticket-graph",
  "code-exploration": "git-worktree",
  "native-verification": "ticket-check",
};

function fingerprint(value) {
  return createHash("sha256").update(value).digest("hex");
}

function selectedPlugins(checkout) {
  let policy;
  try {
    policy = projectCapabilityBindings(workspaceRoot, checkout);
  } catch (error) {
    fail(`Invalid agent context project bindings: ${error.message}`);
  }
  for (const [capability, provider] of Object.entries(providers)) {
    const binding = policy.bindings.get(capability);
    if (binding !== undefined && binding !== provider)
      fail(`Agent plugin unavailable for ${capability}: ${String(binding)}`);
  }
  return { project: policy.project, sources: policy.sources, capabilities: providers };
}

function approval(ticket) {
  const revision = ticket.knowledge_revisions[0]?.revision_id;
  const event = ticket.events.findLast(({ type }) => type === "ticket.approved")?.id;
  if (!ticket.user_reviewed || !revision || revision !== ticket.approved_knowledge_revision_id || !event) {
    fail("Agent assignment requires approval of the current ticket revision");
  }
  return { revision, event };
}

function parseScope(value, primary, limit) {
  let paths;
  try {
    paths = value === undefined ? [] : JSON.parse(value);
  } catch {
    fail("Assignment scope requires a JSON array of checkout-relative paths");
  }
  if (
    !Array.isArray(paths) ||
    paths.length > limit ||
    paths.some(
      (path) =>
        typeof path !== "string" ||
        path.length > 1024 ||
        /[:\\\u0000-\u001f]/u.test(path) ||
        path.split("/").some((part) => ["", ".", ".."].includes(part)),
    )
  )
    fail(`Assignment scope requires up to ${limit} checkout-relative file paths`);
  return [...new Set([primary, ...paths])];
}

// Opaque references bridge local runtime calls. JSON inputs cannot supply these identities.
const references = new WeakMap();
export function internalAssignment(hash) {
  const key = Object.freeze({});
  references.set(key, hash);
  return key;
}
function requireTddAssignmentPhase(db, ticket) {
  const run = activeTicketWorkflowRun(db, ticket.id);
  if (run && run.phase !== "tdd") fail("Agent assignment requires the bound run to enter TDD");
}

export function assignTicketAgent(db, id, options, automatic) {
  return writeTransaction(db, () => {
    const ticket = ticketWithGuidance(db, id);
    requireTddAssignmentPhase(db, ticket);
    guardConflict(db, ticket, "assign");
    const approved = approval(ticket);
    const context = ticketAgentContext(db, id, options);
    const expected = ticketWorkflowCheckout(db, ticket.id);
    if (
      expected &&
      (expected.checkout !== context.code.checkout ||
        expected.branch !== context.code.branch ||
        expected.knowledge_revision_id !== approved.revision)
    ) {
      fail("Use the provisioned ticket worktree and the approved workflow revision");
    }
    selectedPlugins(context.code.checkout);
    const scopedReview = expected?.scoped_review && context.role === "review";
    const scopeOptions = scopedReview && options.scope === undefined
      ? JSON.stringify(expected.write_scope)
      : options.scope;
    const scopeLimit = scopedReview ? Math.max(256, expected.write_scope.length + 101) : (automatic ? 256 : 16);
    const scope = JSON.stringify(parseScope(scopeOptions, context.code.path, scopeLimit));
    let verifier = null;
    if (context.role === "review") {
      const planned = ticketPlanTdd(ticket.execution_plan)?.command;
      const supplied = options.command === undefined ? undefined : parseTicketCheck(options.command);
      if (planned && supplied && JSON.stringify(planned) !== JSON.stringify(supplied))
        fail("Review assignment must use the approved plan's verifier");
      verifier = JSON.stringify(planned ?? supplied ?? parseTicketCheck(undefined));
    }
    const root = resolve(workspaceRoot, context.code.checkout);
    const previous = db
      .prepare(
        "SELECT base_commit FROM ticket_agent_assignments WHERE ticket_id = ? AND approval_event_id = ? AND checkout = ? LIMIT 1",
      )
      .get(Number(id), approved.event, context.code.checkout);
    const base =
      expected?.base_commit || previous?.base_commit ||
      (ticket.base_commit
        ? contextGit(root, "rev-parse", "--verify", "--end-of-options", `${ticket.base_commit}^{commit}`).trim()
        : context.code.head);
    if (automatic) {
      const prior = db
        .prepare("SELECT token_hash FROM ticket_agent_assignments WHERE ticket_id=? AND role=?")
        .get(ticket.id, context.role);
      if (prior && prior.token_hash !== automatic.previous) fail("Assignment changed. Refresh the session");
    }
    const token = randomBytes(32).toString("base64url");
    const row = db
      .prepare(
        `
      INSERT INTO ticket_agent_assignments
        (ticket_id, token_hash, role, approval_event_id, revision_id, checkout, path, query, base_commit, verifier_command, scope_paths)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ticket_id, role) DO UPDATE SET
        token_hash = excluded.token_hash, approval_event_id = excluded.approval_event_id,
        revision_id = excluded.revision_id, checkout = excluded.checkout, path = excluded.path,
        query = excluded.query, base_commit = excluded.base_commit,
        verifier_command = excluded.verifier_command, scope_paths = excluded.scope_paths, context_fingerprint = NULL
      RETURNING id
    `,
      )
      .get(
        Number(id),
        fingerprint(token),
        context.role,
        approved.event,
        approved.revision,
        context.code.checkout,
        context.code.path,
        options.query,
        base,
        verifier,
        scope,
      );
    db.prepare("UPDATE tickets SET candidate_gate_required = 1 WHERE id = ?").run(Number(id));
    const execution = openAgentExecution(db, ticket, approved);
    if (automatic) {
      db.prepare(
        "INSERT OR REPLACE INTO runtime_auto_assignments(assignment_id,binding,owner,agent_type,session_id,branch,lease_expires) VALUES (?,?,?,?,?,?,?)",
      ).run(
        row.id,
        fingerprint(token),
        automatic.owner,
        automatic.agentType,
        automatic.sessionId,
        context.code.branch,
        Date.now() + 15 * 60 * 1000,
      );
    }
    return { execution_id: execution.id, assignment_id: row.id, assignment_token: token, role: context.role };
  });
}

function assignment(db, ticket, token, role) {
  requireTddAssignmentPhase(db, ticket);
  if (!references.has(token) && (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token))) {
    fail("A valid agent assignment token is required");
  }
  const row = db
    .prepare("SELECT * FROM ticket_agent_assignments WHERE ticket_id = ? AND token_hash = ?")
    .get(ticket.id, references.get(token) ?? fingerprint(token));
  if (!row) fail("Agent assignment does not authorize this ticket and role");
  if (role && row.role !== role) {
    throw new PolicyDenial("role-not-permitted", "Agent assignment does not authorize this ticket and role");
  }
  const approved = approval(ticket);
  if (row.approval_event_id !== approved.event || row.revision_id !== approved.revision) {
    fail("Agent assignment approval is stale; request an assignment for the current revision");
  }
  return row;
}

export function validateLocalAssignment(db, ticket, token, checkout, paths) {
  const row = assignment(db, ticket, token, "implementation");
  const files = new Set(JSON.parse(row.scope_paths));
  if (row.checkout !== checkout || paths.some((path) => !files.has(path)))
    fail("Commit only assigned paths in the assigned checkout");
}

function assignedSnapshot(db, ticket, row, includeExcerpt = true) {
  const featureReview = row.role === "review" && ticketWorkflowCheckout(db, ticket.id)?.feature;
  const step = isRuntimeWork(ticket) && !featureReview ? activePlanStep(ticket) : undefined;
  const stepScoped = step !== undefined && row.role === "implementation";
  const context = ticketAgentContext(db, ticket.id, { ...row, stepScoped, includeExcerpt }, row.base_commit);
  if (!context.knowledge.results.length && (!context.knowledge.check || context.knowledge.check.state === "clear"))
    fail("Agent context is missing matching knowledge evidence for the assigned query");
  const plugins = selectedPlugins(row.checkout);
  const root = resolve(workspaceRoot, row.checkout);
  const status = contextGit(
    root,
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignore-submodules=none",
  );
  const pending = status.split("\0").filter(entry => entry && entry !== "?? sdd.workspace.json");
  const diff = contextGit(
    root,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--raw",
    "-z",
    "--binary",
    "--patch",
    row.base_commit,
    "--",
  );
  // With renames disabled each raw record has a header and a single NUL-delimited path.
  const changed = diff
    .split("\0\0", 1)[0]
    .split("\0")
    .filter((_, index) => index % 2 === 1);
  const untracked = pending
    .filter((line) => line.startsWith("?? "))
    .map((line) => line.slice(3));
  changed.push(...untracked);
  // Workspace configuration is runtime metadata and is not part of a source assignment candidate.
  // Recreating the same file must preserve its checkpoint. Only read files
  // assigned to this agent. Other untracked paths still count against review scope.
  const scope = new Set(JSON.parse(row.scope_paths));
  const inputs = untracked.filter((path) => scope.has(path));
  const untrackedDigest = inputs.length ? testInputFingerprint(realpathSync(root), inputs) : null;
  const { revisions, links, contradictions } = context.knowledge.check
    ? { revisions: context.knowledge.check.scope_digest }
    : ticketGraph(db, ticket.id);
  if (step !== undefined) {
    const instructions = step && redactSensitiveValue(planStepInstructions(ticket.execution_plan, step.position));
    context.ticket.active_step = step
      ? {
          position: step.position,
          title: redactSensitiveValue(step.title).slice(0, 240),
          status: step.status,
          ...(instructions && { instructions: instructions.slice(0, 1500) }),
          ...(instructions.length > 1500 && { instructions_truncated: true }),
        }
      : null;
  }
  const hash = fingerprint(
    JSON.stringify([
      context.code.head,
      context.code.branch,
      untrackedDigest,
      context.code.content,
      // Raw headers can contain index-dependent abbreviated object IDs.
      // Bind the complete binary patch and paths instead.
      diff.slice(diff.indexOf("\0\0") + 2),
      changed,
      plugins,
      revisions,
      links,
      contradictions,
      ...(step === undefined ? [] : [row.token_hash, context.ticket.active_step]),
    ]),
  );
  return { context, plugins, changed, hash, clean: pending.length === 0 };
}

const validNativeId = (value) => typeof value === "string" && /^[!-~]{1,256}$/.test(value);

function nativeSessionKey(session) {
  if (
    !session ||
    !["claude-code", "codex", "copilot", "antigravity"].includes(session.harness) ||
    !validNativeId(session.id)
  ) {
    fail("Invalid native agent session identity");
  }
  return { harness: session.harness, hash: fingerprint(session.id) };
}

function requireNativeSession(db, ticket, token, identity) {
  const key = nativeSessionKey(identity);
  const row = assignment(db, ticket, token);
  const execution = currentAgentExecution(db, ticket);
  const session = execution && findExecutionSession(db, execution.id, row.id, key);
  if (!session || session.last_event === "session-end") fail("Native agent session must start or resume first");
  return session;
}

export function recordAgentNativeEvent(db, id, token, identity, { event, action = null, child = null }) {
  return writeTransaction(db, () => {
    const session = requireNativeSession(db, ticketWithGuidance(db, id), token, identity);
    if (["subagent-start", "subagent-stop"].includes(event)) {
      if (!validNativeId(child) || action !== null) fail("Invalid native subagent event");
    } else if (event === "after-action") {
      if (
        !["start-implementation", "update-step", "edit", "run-tdd", "verify", "deliver", "request-review"].includes(
          action,
        ) ||
        child !== null
      )
        fail("Invalid native tool event");
    } else if (event !== "session-end" || child !== null || action !== null) {
      fail("Unknown native lifecycle event");
    }
    const subject = child === null ? null : fingerprint(JSON.stringify([identity.harness, identity.id, child]));
    insertNativeEvent(db, session.id, { event, action, subject });
  });
}

export function ticketAgentHook(
  db,
  id,
  { assignment_token, event, action, max_bytes, categories, step, commit, paths },
  nativeSession,
  changesOnly = false,
) {
  if (event === "before-action") {
    if (categories !== undefined) fail("Context categories require step-start or step-resume");
    if (
      !(nativeSession && ["edit", "update-step", "deliver"].includes(action)) &&
      !["start-implementation", "run-tdd", "verify", "request-review"].includes(action)
    )
      fail("Unknown agent hook action");
    const outcome = writeTransaction(db, () => {
      const ticket = ticketWithGuidance(db, id);
      const session = nativeSession && requireNativeSession(db, ticket, assignment_token, nativeSession);
      try {
        if (action === "edit") {
          const row = assignment(db, ticket, assignment_token, "implementation");
          const context = requireAgentContext(db, ticket, { assignment_token }, "implementation", session);
          if (context.execution.stage !== "implementing") fail("Start implementation before editing");
          const root = resolve(workspaceRoot, row.checkout);
          const scope = new Set(JSON.parse(row.scope_paths));
          if (!paths?.length) fail("Missing file paths");
          for (const path of paths) {
            const file = typeof path === "string" ? relative(root, resolve(root, path)).split(sep).join("/") : "";
            if (!scope.has(file)) throw new PolicyDenial("candidate-out-of-scope", "Edit only assigned paths");
            let segment = root;
            for (const part of file.split("/")) {
              segment = resolve(segment, part);
              if (lstatSync(segment, { throwIfNoEntry: false })?.isSymbolicLink())
                fail("Symbolic links are outside edit scope");
            }
            const { tdd } = context;
            if (!tdd || tdd.testFiles.includes(file)) continue;
            const proof = ticket.events.findLast(
              (e) =>
                (e.type === "ticket.tdd_red" || (e.type === "ticket.tdd_started" && e.payload.phase === "red")) &&
                e.payload.execution_id === context.execution.id,
            )?.payload;
            const reviewer = db
              .prepare("SELECT * FROM ticket_agent_assignments WHERE ticket_id=? AND role='review'")
              .get(ticket.id);
            if (
              !proof ||
              !reviewer ||
              reviewer.checkout !== row.checkout ||
              proof.review_binding !== fingerprint(reviewer.token_hash) ||
              proof.commit !== context.head ||
              proof.branch !== context.branch ||
              proof.snapshot.baseCommit !== context.baseCommit ||
              proof.run.testFingerprint !== testInputFingerprint(root, [...new Set(tdd.testFiles)].sort())
            )
              throw new PolicyDenial(
                "red-required",
                "Run sdd tdd-check --ticket " + ticket.id + " --phase red on the review assignment",
              );
          }
          return { allowed: true, action };
        }
        if (action === "update-step") {
          resolveProgressStep(db, ticket, { assignment_token, step }, session);
          return { allowed: true, action };
        }
        const context = checkAssignedTicketAction(db, ticket, { assignment_token, action, commit });
        if (!context) fail("Before-action requires a managed ticket assignment");
        return { allowed: true, action, candidate: context.head };
      } catch (error) {
        if (!(error instanceof PolicyDenial)) throw error;
        const actor = assignment(db, ticket, assignment_token);
        const execution = currentAgentExecution(db, ticket);
        if (!execution) throw error;
        insertPolicyViolation(db, execution, actor.id, action, error.reason);
        return error;
      }
    });
    if (outcome instanceof PolicyDenial) throw outcome;
    return outcome;
  }
  if (!["step-start", "step-resume"].includes(event) || action !== undefined) fail("Unknown agent context hook event");
  const selection = parseAssignmentContextCategories(categories);
  const sessionKey = nativeSession && nativeSessionKey(nativeSession);

  return writeTransaction(db, () => {
    const ticket = ticketWithGuidance(db, id);
    const row = assignment(db, ticket, assignment_token);
    const session = changesOnly && requireNativeSession(db, ticket, assignment_token, nativeSession);
    const snapshot = assignedSnapshot(db, ticket, row);
    const execution = openAgentExecution(db, ticket, { event: row.approval_event_id, revision: row.revision_id });
    if (
      session &&
      row.context_fingerprint === snapshot.hash &&
      findExecutionCheckpoint(db, execution, row.id, snapshot.hash)?.id === session.checkpoint_id
    )
      return undefined;
    const checkpoint = checkpointAgentExecution(db, execution, row, snapshot);
    db.prepare("UPDATE ticket_agent_assignments SET context_fingerprint = ? WHERE id = ?").run(snapshot.hash, row.id);
    const result = {
      assignment: {
        id: row.id,
        role: row.role,
        path: row.path,
        checkout: row.checkout,
        scope: JSON.parse(row.scope_paths),
      },
      execution,
      checkpoint,
      context: snapshot.context,
      plugins: snapshot.plugins,
      next_action: nextWorkflowAction(execution, row.role),
    };
    if (
      result.next_action === "verify" &&
      ticketPlanTdd(ticket.execution_plan) &&
      !hasTicketTdd(ticket, {
        execution,
        assignmentId: row.id,
        fingerprint: snapshot.hash,
        head: snapshot.context.code.head,
      })
    ) {
      result.next_action = "run-tdd";
    }
    const requestedBudget = max_bytes === undefined ? null : Number(max_bytes);
    if (requestedBudget !== null && (!/^\d+$/.test(String(max_bytes)) || !Number.isSafeInteger(requestedBudget))) {
      fail("Context budget must be a whole number");
    }
    const budget = Math.min(requestedBudget ?? 32768, nativeSession ? 12288 : 32768);
    const runtimeWork = isRuntimeWork(ticket);
    const stageSelection = runtimeWork ? workflowContextCategories(execution, result.next_action) : undefined;
    if (runtimeWork && selection && [...stageSelection].some((category) => !selection.has(category))) {
      fail("Context selection must include the required stage context categories");
    }
    const effectiveSelection = selection ?? stageSelection;
    const blocked = runtimeWork && result.context.knowledge.check?.state !== "clear";
    if (blocked) result.next_action = "resolve-conflict";
    const response = projectAssignmentContext(result, budget, blocked ? new Set() : effectiveSelection);
    if (
      runtimeWork &&
      !blocked &&
      ((stageSelection.has("knowledge") && !response.context.knowledge.results?.length) ||
        (stageSelection.has("source") && !Object.hasOwn(response.context.code, "content")) ||
        (stageSelection.has("task") && !Object.hasOwn(response.context.ticket, "specification_excerpt")) ||
        (stageSelection.has("capability") && !Object.hasOwn(response, "plugins")))
    )
      fail("Context budget is too small for required stage context");
    recordContextDelivery(db, checkpoint.id, response, requestedBudget, budget);
    if (sessionKey) saveExecutionSession(db, execution.id, row.id, checkpoint.id, { ...sessionKey, event });
    return response;
  });
}

export function ticketAssignmentSource(db, id, { assignment_token, path, max_bytes = 8192 }) {
  return writeTransaction(db, () => {
    const ticket = ticketWithGuidance(db, id);
    const row = assignment(db, ticket, assignment_token);
    if (!JSON.parse(row.scope_paths).includes(path)) fail("Source path is outside the assignment scope");
    const code = redactSensitiveValue(readCode(path, row.checkout, row.role, row.base_commit));
    const response = boundedAgentContext(
      { assignment_id: row.id, revision_id: row.revision_id, code },
      max_bytes,
      512,
      [
        ["code.diff", code, "diff"],
        ["code.content", code, "content"],
      ],
    );
    const execution = currentAgentExecution(db, ticket);
    if (execution) recordSourceDelivery(db, execution.id, response, Number(max_bytes));
    return response;
  });
}

export function ticketAssignmentKnowledge(db, id, { assignment_token, query, view, cursor, max_bytes = 8192 }) {
  return writeTransaction(db, () => {
    const ticket = ticketWithGuidance(db, id);
    const row = assignment(db, ticket, assignment_token);
    const execution = currentAgentExecution(db, ticket);
    if (!execution) fail("Agent execution is missing; request a current assignment");
    validateAgentContextQuery(query);
    if (!Number.isInteger(max_bytes) || max_bytes < 1024 || max_bytes > 32768) {
      fail("Knowledge budget must be an integer from 1024 to 32768 bytes");
    }
    const budget = max_bytes;
    if (view === "current") {
      const response = currentKnowledge(db, ticket.id, {
        query,
        cursor,
        limit: 5,
        max_bytes: budget,
        assignment_id: row.id,
      });
      recordKnowledgeDelivery(db, execution.id, response, budget);
      return response;
    }
    const knowledge = searchTicketKnowledge(db, ticket.id, query, { limit: 5, max_bytes: budget });
    const response = {
      assignment_id: row.id,
      revision_id: row.revision_id,
      results: redactSensitiveValue(knowledge.results),
      unresolved_contradictions: knowledge.unresolved_contradictions,
      truncated: knowledge.truncated,
    };
    while (Buffer.byteLength(JSON.stringify(response)) > budget) {
      response.results.pop();
      response.truncated = true;
    }
    recordKnowledgeDelivery(db, execution.id, response, budget);
    return response;
  });
}

export function ticketAssignmentSkill(db, id, { assignment_token, name }) {
  return writeTransaction(db, () => {
    const ticket = ticketWithGuidance(db, id);
    const row = assignment(db, ticket, assignment_token);
    const execution = currentAgentExecution(db, ticket);
    if (!execution) fail("Agent execution is missing; request a current assignment");
    const skills = new Set(workflowForTicket(ticket).nodes.flatMap((node) => node.skills ?? []));
    const response = readAssignmentSkill(name, skills, {
      assignment_id: row.id,
      execution_id: execution.id,
    });
    recordSkillDelivery(db, response);
    return response;
  });
}

export function hasAgentAssignments(db, id) {
  return Boolean(db.prepare("SELECT 1 FROM ticket_agent_assignments WHERE ticket_id = ? LIMIT 1").get(id));
}

function reviewPathAllowed(path, scope, approvedRoots) {
  if (!approvedRoots) return scope.has(path);
  const contains = (root) => path === root || path.startsWith(root + "/");
  return approvedRoots.some(contains) && [...scope].some(contains);
}

export function requireAgentContext(db, ticket, args, role, session) {
  if (!hasAgentAssignments(db, ticket.id)) return null;
  const row = assignment(db, ticket, args.assignment_token, role);
  guardConflict(db, ticket, "assignment-" + role, {}, { assignment: row.id });
  const snapshot = assignedSnapshot(db, ticket, row, false);
  if (row.context_fingerprint !== snapshot.hash) {
    throw new PolicyDenial("stale-context", "Agent context is missing or stale; call step-resume");
  }
  const execution = currentAgentExecution(db, ticket);
  if (!execution) fail("Execution checkpoint is missing; call step-resume");
  if (isRuntimeWork(ticket)) {
    const current = findExecutionCheckpoint(db, execution, row.id, snapshot.hash);
    if (!current || (session && session.checkpoint_id !== current.id)) {
      throw new PolicyDenial("missing-stage-context", "Agent is missing current stage context; call step-resume");
    }
  }
  const scope = new Set(JSON.parse(row.scope_paths));
  if (role === "review") {
    const expected = ticketWorkflowCheckout(db, ticket.id);
    const approvedRoots = expected?.scoped_review ? expected.write_scope : undefined;
    if (snapshot.changed.some((path) => !reviewPathAllowed(path, scope, approvedRoots)))
      throw new PolicyDenial("candidate-out-of-scope", "Review candidate contains changes outside the assignment scope");
  }
  return {
    head: snapshot.context.code.head,
    clean: snapshot.clean,
    branch: snapshot.context.code.branch,
    checkout: row.checkout,
    assignmentId: row.id,
    reviewBinding: fingerprint(row.token_hash),
    fingerprint: snapshot.hash,
    command: row.verifier_command,
    baseCommit: row.base_commit,
    tdd: ticketPlanTdd(ticket.execution_plan),
    execution,
  };
}
