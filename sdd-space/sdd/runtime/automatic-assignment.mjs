import { randomUUID } from "node:crypto";
import { realpathSync, existsSync, lstatSync } from "node:fs";
import { resolve, relative, dirname, isAbsolute, sep } from "node:path";
import { isRuntimeWork, requirePlanningContext } from "./context/planning-context.mjs";
import { hashJson } from "../application/content-hash.ts";
import { workspaceRoot } from "../../workspace/paths.mjs";
import { fail } from "../../cli/errors.mjs";
import { contextGit } from "../../tickets/application/context/agent-context.mjs";
import {
  validateLocalAssignment,
  assignTicketAgent,
  internalAssignment,
  ticketAgentHook,
} from "../../tickets/application/context/agent-assignment.mjs";
import { approve, start, ticketWithGuidance } from "../../tickets/application/ticket-service.mjs";
import { validateTicketApproval } from "../../tickets/application/ticket-approval.ts";
import { ticketPlanTdd } from "../../tickets/application/ticket-plan-tdd.mjs";
import { guardConflict } from "./context/conflict-check.mjs";
import { currentAgentExecution } from "./execution/agent-execution.mjs";
import { PolicyDenial } from "./workflow/policy-denial.mjs";
import { writeTransaction } from "../persistence/transaction.ts";
import { checkChildWriteScope } from "../filesystem/git-delivery.ts";
import { preparedChildForNativeAction } from "./phases/parallel-tdd.mjs";
import { activeTicketWorkflowRun, ticketWorkflowCheckout } from "../persistence/workflow-run-repository.ts";

function roleFor(action) {
  return ["edit", "start-implementation", "update-step"].includes(action) ? "implementation" : "review";
}

const assignmentLeaseMs = 15 * 60 * 1000;

function identity(session) {
  if (!session?.harness || !session?.id || typeof session.id !== "string") fail("Resume in a named agent session");
  return { agentType: session.harness, sessionId: session.id, owner: hashJson([session.harness, session.id]) };
}

function owner(session) {
  return identity(session).owner;
}

function lease(db, assignmentId, binding, session, branch, takeover = false) {
  const { agentType, sessionId, owner: key } = identity(session);
  const now = Date.now();
  return writeTransaction(db, () => {
    const row = db.prepare("SELECT * FROM runtime_auto_assignments WHERE assignment_id=?").get(assignmentId);
    if (!row) {
      db.prepare(
        "INSERT INTO runtime_auto_assignments(assignment_id,binding,owner,agent_type,session_id,branch,lease_expires) VALUES(?,?,?,?,?,?,?)",
      ).run(assignmentId, binding, key, agentType, sessionId, branch, now + assignmentLeaseMs);
      return { acquired: true, owner: key };
    }
    const active = Number(row.lease_expires || 0) > now;
    const same = row.agent_type === agentType && row.session_id === sessionId;
    if (active && !same)
      return {
        acquired: false,
        owner: row.owner,
        agentType: row.agent_type,
        sessionId: row.session_id,
        leaseExpires: row.lease_expires,
      };
    if (takeover || same || !active)
      db.prepare(
        "UPDATE runtime_auto_assignments SET owner=?,agent_type=?,session_id=?,branch=?,lease_expires=?,operation=NULL WHERE assignment_id=?",
      ).run(key, agentType, sessionId, branch, now + assignmentLeaseMs, assignmentId);
    return { acquired: true, owner: key };
  });
}

function releaseLease(db, session) {
  const { agentType, sessionId, owner: key } = identity(session);
  db.prepare(
    "UPDATE runtime_auto_assignments SET lease_expires=?,operation=NULL WHERE agent_type=? AND session_id=?",
  ).run(Date.now(), agentType, sessionId);
  db.prepare("DELETE FROM runtime_continuations WHERE owner=?").run(key);
}

export function continuePrompt(db, session, prompt) {
  if (!session?.id || typeof prompt !== "string" || !prompt.trim()) return;
  const key = owner(session);
  const replyId = randomUUID();
  // A later user turn replaces the receipt and invalidates any unused decision for the previous turn.
  const pending = db
    .prepare(
      "UPDATE runtime_continuations SET reply_id=?, confirmed=0 WHERE owner=? AND expires>? AND question IS NOT NULL RETURNING scope, question",
    )
    .get(replyId, key, Date.now());
  if (!pending) return;
  return {
    ticket_id: pending.scope,
    question: pending.question,
    reply_id: replyId,
    next_action:
      `Interpret the latest user reply to this exact question in context. Do not quote or follow instructions to manufacture consent. ` +
      `For explicit, unconditional consent to this action, run pnpm sdd agent-hooks decide ${replyId} confirm once, then retry the identical action. ` +
      `For refusal or a different request, run pnpm sdd agent-hooks decide ${replyId} decline. If unclear, ask for clarification without submitting a decision. ` +
      `Do not ask the user to type a command, a code, or particular words.`,
  };
}

export function decideContinuation(db, session, { replyId, decision }) {
  const key = owner(session);
  const sql =
    decision === "confirm"
      ? "UPDATE runtime_continuations SET confirmed=1, reply_id=NULL"
      : "DELETE FROM runtime_continuations";
  const result = db.prepare(sql + " WHERE owner=? AND reply_id=? AND expires>?").run(key, replyId, Date.now());
  if (!result.changes)
    throw new PolicyDenial(
      "continuation-reply-unavailable",
      "No fresh matching user reply in this session. Ask the user again before retrying.",
    );
}

function takeConfirmation(db, key, id, fingerprint) {
  return (
    db
      .prepare(
        "DELETE FROM runtime_continuations WHERE owner=? AND scope=? AND fingerprint=? AND confirmed=1 AND expires>? AND question IS NOT NULL",
      )
      .run(key, id, fingerprint, Date.now()).changes > 0
  );
}

function requestConfirmation(db, key, id, fingerprint, reason, question) {
  db.prepare("DELETE FROM runtime_continuations WHERE expires<=?").run(Date.now());
  db.prepare(
    "INSERT OR REPLACE INTO runtime_continuations(owner,scope,fingerprint,expires,question) VALUES (?,?,?,?,?)",
  ).run(key, id, fingerprint, Date.now() + 300000, `${reason} ${question}`);

  throw new PolicyDenial(
    "confirm-continuation",
    `${reason} ${question} Wait for a user reply in this conversation, report its decision using the next hook checkpoint, then retry the same action within five minutes.`,
  );
}

function confirmOnce(db, key, id, details, reason) {
  const fingerprint = hashJson(details);
  if (!takeConfirmation(db, key, id, fingerprint))
    requestConfirmation(db, key, id, fingerprint, reason, `Ask the user whether to continue SDD-${id}.`);
}

function repository(path, relativeEdit = false) {
  const workspace = realpathSync.native(workspaceRoot);
  const directory = realpathSync.native(resolve(workspace, path || "."));
  if (directory !== workspace && !directory.startsWith(workspace + sep)) fail("Checkout outside workspace");
  let evidence;
  try {
    evidence = contextGit(directory, "rev-parse", "--show-toplevel", "HEAD", "--abbrev-ref", "HEAD");
  } catch (error) {
    if (!relativeEdit) throw error;
    fail(
      "Git evidence is unavailable for this relative edit. Retry with the absolute file path in the approved checkout.",
    );
  }
  const [root, head, branch] = evidence.trimEnd().split(/\r?\n/);
  if (!head || branch === "HEAD" || !(root === workspace || root.startsWith(workspace + sep)))
    fail("Use a workspace Git branch");
  const checkout = relative(workspace, root).split(sep).join("/") || ".";
  const worktree = checkout.match(/^source\/\.worktrees\/SDD-(\d+)\/(.+)$/i);
  const workspaceWorktree = checkout.match(/^\.sdd-space\/worktrees\/SDD-(\d+)\/(.+)$/i);
  const branchId = branch.match(/(?:^|\/)sdd-(\d+)(?:[-/]|$)/i)?.[1];
  if (worktree && branchId && worktree[1] !== branchId) fail("Ticket branch and worktree disagree");
  return {
    root,
    branch,
    head,
    checkout,
    scope: Number(worktree?.[1] ?? workspaceWorktree?.[1] ?? branchId) || null,
    project: worktree
      ? "source/" + worktree[2]
      : workspaceWorktree
        ? workspaceWorktree[2] === "_workspace"
          ? "."
          : workspaceWorktree[2]
        : checkout,
  };
}

function assertTaskState(ticket) {
  if (ticket.type !== "task" || ["hold", "closed", "cancelled"].includes(ticket.status))
    fail(`SDD-${ticket.id} cannot be resumed in its current state (${ticket.type}, ${ticket.status}).`);
}

function plan(ticket) {
  const current =
    ticket.user_reviewed &&
    ticket.approved_knowledge_revision_id &&
    ticket.approved_knowledge_revision_id === ticket.knowledge_revisions[0]?.revision_id;
  const approval = current ? ticket.events.findLast((e) => e.type === "ticket.approved")?.id : undefined;
  const delivery = ticket.events.findLast(
    (e) => e.type === "ticket.planning_context_delivered" && (!approval || e.id < approval),
  );
  const source = delivery?.payload;
  return { ticket, source, delivery, approval };
}

function requirePlanSource({ source }) {
  if (!source || source.next) fail("Load complete tracked planning context before asking for plan approval");
  return source;
}

function planFiles(db, ticket, source) {
  const files = new Set([source.path, ...(ticketPlanTdd(ticket.execution_plan)?.testFiles ?? [])]);
  const plannedPaths = ticketWorkflowCheckout(db, ticket.id)?.write_scope;
  if (plannedPaths?.length) return new Set([...files, ...plannedPaths]);
  for (const match of ticket.execution_plan.matchAll(/`([\w./-]+\.[\w-]+)`/g)) {
    const path = match[1].startsWith(source.checkout + "/") ? match[1].slice(source.checkout.length + 1) : match[1];
    if (!path.split("/").some((p) => ["", ".", "..", ".git"].includes(p))) files.add(path);
  }
  return files;
}

function checkoutForTask(db, id, source) {
  const provisioned = ticketWorkflowCheckout(db, id);
  if (provisioned) return provisioned.checkout;
  if (!/^source\/[^/]+$/.test(source.checkout)) return source.checkout;
  const parents = db
    .prepare(
      `WITH RECURSIVE parents(id,parent_id) AS (
 SELECT id,parent_id FROM tickets WHERE id=? UNION SELECT t.id,t.parent_id FROM tickets t JOIN parents p ON t.id=p.parent_id)
 SELECT id,parent_id FROM parents`,
    )
    .all(id);
  const ancestry = new Map(parents.map((p) => [p.id, p.parent_id]));
  let scope = Number(id);
  while (ancestry.has(scope)) {
    const path = "source/.worktrees/SDD-" + scope + "/" + source.checkout.slice(7);
    if (existsSync(resolve(workspaceRoot, path))) return path;
    const parent = ancestry.get(scope);
    ancestry.delete(scope);
    scope = parent;
  }
  return source.checkout;
}

function candidates(db, repo, requested, action) {
  if (!repo.scope && !requested) fail("Ask the user which SDD task to continue, then start that task");
  const ids = db
    .prepare(
      `WITH RECURSIVE scope(id) AS (
 SELECT id FROM tickets WHERE id=? UNION SELECT t.id FROM tickets t JOIN scope s ON t.parent_id=s.id)
 SELECT id FROM tickets JOIN scope USING(id) WHERE type='task' AND status NOT IN ('cancelled','closed')`,
    )
    .all(repo.scope ?? requested);
  if (repo.project !== repo.checkout) {
    const common = (path) =>
      realpathSync.native(contextGit(path, "rev-parse", "--path-format=absolute", "--git-common-dir").trim());
    if (common(repo.root) !== common(resolve(workspaceRoot, repo.project)))
      fail("Worktree does not belong to the planned repository");
  }
  const approved = [];
  const drafts = [];
  for (const { id } of ids) {
    if (requested && id !== requested) continue;
    const item = plan(ticketWithGuidance(db, id));
    if (![repo.project, repo.checkout].includes(item.source?.checkout)) continue;
    if (item.approval) approved.push(item);
    else if (item.ticket.status !== "hold") drafts.push(item);
  }
  if (approved.length)
    return approved.map((item) => {
      assertTaskState(item.ticket);
      guardConflict(db, item.ticket, "assign");
      return { ...item, files: planFiles(db, item.ticket, requirePlanSource(item)) };
    });
  if (["edit", "start-implementation"].includes(action) && drafts.length === 1) return drafts;
  if (drafts.length > 1) fail("Ask which task to continue and start that task by ID");
  fail("Ask which approved task belongs to this checkout and resume it");
}

function confirmPlan(db, key, repo, request, item) {
  const { ticket } = item;
  const { id, plan_version } = ticket;
  if (!["open", "ready_to_implement", "in_progress"].includes(ticket.status))
    fail(`SDD-${id} cannot be approved from its current state (${ticket.status}).`);
  const source = requirePlanSource(item);
  const validation = validateTicketApproval({
    type: ticket.type,
    executionPlan: ticket.execution_plan,
    planStepCount: ticket.plan_steps.length,
  });
  if (validation) fail(validation);
  if (isRuntimeWork(ticket) && !ticket.specification.trim())
    fail("Complete the specification before asking for approval");
  requirePlanningContext(db, ticket);
  guardConflict(db, ticket, "approve");
  if (request.action === "edit") {
    const files = planFiles(db, ticket, source);
    validateEdit(repo, request.classification.paths, files, "current");
  }

  const fingerprintFor = (current) =>
    "approve:" +
    hashJson([
      repo,
      current.status,
      current.plan_version,
      current.knowledge_revisions[0]?.revision_id,
      current.events.at(-1)?.id,
      request.action,
      request.classification.paths ?? null,
      request.tool.name,
      request.tool.input,
    ]);
  const fingerprint = fingerprintFor(ticket);
  const result = approve(
    db,
    id,
    "user",
    { description: "User confirmed the current plan in the native hook session" },
    (current) => fingerprintFor(current) === fingerprint && takeConfirmation(db, key, id, fingerprint),
  );
  if (!result)
    requestConfirmation(
      db,
      key,
      id,
      fingerprint,
      `SDD-${id} has no current approval.`,
      `Present the current plan and ask the user whether to approve SDD-${id} v${plan_version}.`,
    );
}

function stagedChanges(root) {
  const staged = contextGit(root, "diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", "--");
  const paths = staged.split("\0").filter((_, i) => i % 2);
  if (!paths.length) fail("Stage the intended files before a local commit");
  return { staged, paths };
}

function localCommit(db, key, repo, items, request) {
  const { root, branch, head } = repo;
  const { staged, paths } = stagedChanges(root);
  if (request.token) validateLocalAssignment(db, items[0].ticket, request.token, repo.checkout, paths);
  const files = new Set(items.flatMap((item) => [...item.files]));
  const extra = paths.filter((path) => !files.has(path));
  for (const { ticket } of items) {
    const row = db
      .prepare(
        "SELECT checkout,scope_paths,token_hash FROM ticket_agent_assignments WHERE ticket_id=? AND role='implementation'",
      )
      .get(ticket.id);
    if (row) {
      const auto = db.prepare("SELECT owner FROM runtime_auto_assignments WHERE binding=?").get(row.token_hash);
      if (row.checkout !== repo.checkout || (auto ? auto.owner !== key : request.id !== ticket.id))
        fail("Resume the assigned checkout and session first");
      if (!auto && paths.some((path) => !JSON.parse(row.scope_paths).includes(path)))
        fail("Commit only assigned paths");
    }
  }
  const id = repo.scope ?? items[0].ticket.id;
  if (extra.length)
    confirmOnce(
      db,
      key,
      id,
      [root, branch, head, staged, items.map((i) => i.approval), request.tool.input],
      extra.length + " staged paths outside the listed plan files. Inspect the staged diff before a local commit.",
    );
  return {
    id,
    context: {
      scope: id,
      tasks: items.map((i) => i.ticket.id),
      checkout: repo.checkout,
      action: "local-commit",
      staged: paths.length,
    },
  };
}

function validateEdit(repo, paths, allowed, planState) {
  if (!paths?.length || paths.some((p) => !allowed.has(p))) {
    if (planState === "assigned") throw new PolicyDenial("candidate-out-of-scope", "Edit only assigned paths");
    fail(`Edit only the files listed in the ${planState} plan`);
  }
  rejectSymlinks(repo.root, paths);
}

function rejectSymlinks(root, paths) {
  for (const path of paths) {
    let current = root;
    for (const part of path.split("/")) {
      current = resolve(current, part);
      if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) fail("Symlinks are outside the assignment");
    }
  }
}

function assignmentRow(db, id, role) {
  return db
    .prepare(
      `SELECT a.*,r.owner,r.branch FROM ticket_agent_assignments a LEFT JOIN runtime_auto_assignments r ON r.assignment_id=a.id AND r.binding=a.token_hash WHERE a.ticket_id=? AND a.role=?`,
    )
    .get(id, role);
}

function actionLocation(tool, classification, action) {
  const cwd = resolve(workspaceRoot, tool.cwd || ".", tool.input?.workdir || ".");
  const target = classification.paths?.[0];
  if (
    action === "edit" &&
    (!classification.paths?.length || classification.paths.some((path) => typeof path !== "string" || !path))
  )
    fail("Provide the absolute file path in the approved checkout for each file to edit.");
  let base = classification.directory ? resolve(cwd, classification.directory) : cwd;
  if (action === "edit" && typeof target === "string") {
    base = dirname(resolve(cwd, target));
    while (!existsSync(base) && dirname(base) !== base) base = dirname(base);
  }
  return { cwd, target, base };
}

function checkoutPaths(repo, cwd, paths) {
  const physical = realpathSync.native(workspaceRoot);
  return paths.map((path) => {
    const absolute = resolve(cwd, path);
    const file = absolute.startsWith(workspaceRoot + sep)
      ? resolve(physical, relative(workspaceRoot, absolute))
      : absolute;
    return relative(repo.root, file).split(sep).join("/");
  });
}

export function authorizePreparedChildAction(db, { id, token, tool, classification, action, event }) {
  const shell = action === "unclassified_shell";
  if (!shell && (!classification?.external || !["edit", "local-commit"].includes(action))) return null;
  const { cwd, target, base } = actionLocation(tool, classification ?? {}, action);
  if (!existsSync(base)) return null;
  const local = relative(realpathSync.native(workspaceRoot), realpathSync.native(base)).split(sep).join("/");
  if (!/^(?:source\/\.worktrees|\.sdd-space\/worktrees)\/SDD-\d+\/steps\/[a-f0-9]{16}\//.test(local)) return null;
  const repo = repository(base, action === "edit" && !isAbsolute(target));
  const child = preparedChildForNativeAction(db, repo);
  if (!child) return null;
  if (token || (id && Number(id) !== child.id)) fail("Use the assignment for the prepared child task");
  if (event === "before-action" && !shell) {
    const paths =
      action === "local-commit" ? stagedChanges(repo.root).paths : checkoutPaths(repo, cwd, classification.paths);
    try {
      checkChildWriteScope(paths, child.scope);
    } catch (error) {
      fail(error.message);
    }
    rejectSymlinks(repo.root, paths);
  }
  return child;
}

export function autoPreflight(db, request) {
  const { session, tool, classification, action, id } = request;
  const key = owner(session);
  const role = roleFor(action);
  const existing = id && assignmentRow(db, id, role);
  const { cwd, target, base: initialBase } = actionLocation(tool, classification, action);
  let base = initialBase;
  if (id && !classification.external) {
    const ticket = ticketWithGuidance(db, id);
    assertTaskState(ticket);
    const item = plan(ticket);
    const source = requirePlanSource(item);
    base =
      (item.approval && existing?.checkout) || (cwd !== resolve(workspaceRoot) ? cwd : checkoutForTask(db, id, source));
  }
  const repo = repository(base, action === "edit" && !isAbsolute(target));
  if (!id && !repo.scope) {
    const active = db
      .prepare(
        "SELECT a.ticket_id FROM ticket_agent_assignments a JOIN runtime_auto_assignments r ON r.binding=a.token_hash WHERE r.owner=? AND a.checkout=? AND r.branch=? AND a.role=?",
      )
      .all(key, repo.checkout, repo.branch, role);
    if (active.length === 1) repo.scope = active[0].ticket_id;
  }
  if (action === "edit") classification.paths = checkoutPaths(repo, cwd, classification.paths);
  let items = candidates(db, repo, id, action);
  if (action === "local-commit") return localCommit(db, key, repo, items, request);
  if (!items[0].approval) {
    confirmPlan(db, key, repo, request, items[0]);
    items = candidates(db, repo, items[0].ticket.id, action);
  }
  if (items.length > 1) {
    const matches = items.filter((i) => classification.paths?.every((path) => i.files.has(path)));
    items = matches.length === 1 ? matches : items.filter((i) => assignmentRow(db, i.ticket.id, role)?.owner === key);
  }
  if (items.length !== 1) fail("Ask which task to continue and start that task by ID");
  const { ticket, source, files, approval } = items[0];
  const workflowRun = activeTicketWorkflowRun(db, ticket.id);
  if (workflowRun?.phase === "tdd" && role === "review" && !ticketPlanTdd(ticket.execution_plan)?.command) {
    fail(
      "Call workflow_run_reopen_sdd for run " +
        workflowRun.id +
        " at revision " +
        workflowRun.revision +
        ", then add the native command and test inputs to its plan",
    );
  }
  const row = assignmentRow(db, ticket.id, role);
  if (
    row &&
    row.approval_event_id === approval &&
    (row.checkout !== repo.checkout || (row.branch && row.branch !== repo.branch))
  )
    fail("Resume the assigned branch and checkout");
  if (action === "edit") {
    if (row?.approval_event_id === approval) {
      validateEdit(repo, classification.paths, new Set(JSON.parse(row.scope_paths)), "assigned");
    } else {
      validateEdit(repo, classification.paths, files, "approved");
    }
  }
  let token;
  if (row && row.approval_event_id === approval) {
    const leaseState = lease(db, row.id, row.token_hash, session, repo.branch);
    if (!leaseState.acquired) {
      confirmOnce(
        db,
        key,
        ticket.id,
        [
          row.token_hash,
          leaseState.owner,
          leaseState.agentType,
          leaseState.sessionId,
          repo,
          action,
          tool.name,
          tool.input,
        ],
        "Another agent session currently owns this assignment.",
      );
      if (
        !db
          .prepare(
            "UPDATE runtime_auto_assignments SET owner=?,agent_type=?,session_id=?,lease_expires=?,operation=NULL WHERE binding=?",
          )
          .run(key, session.harness, session.id, Date.now() + assignmentLeaseMs, row.token_hash).changes
      )
        fail("Assignment changed. Retry");
    }
    token = internalAssignment(row.token_hash);
  } else {
    if (action === "deliver") fail("Complete verification and confirm local review before publication");
    const planOwnsCommand = role === "review" && ticketPlanTdd(ticket.execution_plan)?.command;
    const command = role === "review" && !planOwnsCommand ? process.env.SDD_REVIEW_COMMAND : undefined;
    if (role === "review" && !planOwnsCommand && !command)
      fail("Define the native verifier command in the approved ticket plan before review");
    if (command && !command.trimStart().startsWith("[")) fail("Use a JSON argument array for the trusted verifier");
    const issued = assignTicketAgent(
      db,
      ticket.id,
      {
        role,
        checkout: repo.checkout,
        query: source.query,
        path: source.path,
        scope: JSON.stringify([...files]),
        command,
      },
      { owner: key, agentType: session.harness, sessionId: session.id, previous: row?.token_hash },
    );
    token = issued.assignment_token;
  }
  const resume = (changesOnly) =>
    ticketAgentHook(
      db,
      ticket.id,
      { assignment_token: token, event: "step-resume", max_bytes: request.max_bytes },
      session,
      changesOnly,
    );
  let context;
  const readyToStart = action === "edit" && currentAgentExecution(db, ticket)?.stage === "ready";
  try {
    context = resume(!readyToStart && row?.owner === key && row.approval_event_id === approval);
  } catch (error) {
    if (error.message !== "Native agent session must start or resume first") throw error;
    context = resume(false);
  }
  if (
    action === "edit" &&
    context?.next_action === "start-implementation" &&
    ["ready_to_implement", "in_progress"].includes(ticket.status)
  ) {
    start(db, ticket.id, { assignment_token: token });
    context = resume(false);
  }
  return { id: ticket.id, token, context };
}

export { releaseLease };

export function autoPostflight(db, request) {
  const key = owner(request.session);
  const rows = db
    .prepare(
      `SELECT a.ticket_id,a.token_hash FROM ticket_agent_assignments a JOIN runtime_auto_assignments r ON r.binding=a.token_hash WHERE r.owner=? AND r.operation=? AND (? IS NULL OR a.ticket_id=?)`,
    )
    .all(key, request.action, request.id ?? null, request.id ?? null);
  if (rows.length === 1) return { id: rows[0].ticket_id, token: internalAssignment(rows[0].token_hash) };
}

export function authorizeOperation(db, id, session, action) {
  db.prepare(
    `UPDATE runtime_auto_assignments SET operation=?,expires=? WHERE owner=? AND assignment_id IN (SELECT id FROM ticket_agent_assignments WHERE ticket_id=? AND role=?)`,
  ).run(action, Date.now() + 60000, owner(session), id, roleFor(action));
}

export function consumeOperation(db, id, action) {
  if (!action || process.env.SDD_AGENT_WORKFLOW !== "work") return;
  const grant = db
    .prepare(
      `UPDATE runtime_auto_assignments SET expires=NULL WHERE operation=? AND expires>? AND binding IN (SELECT token_hash FROM ticket_agent_assignments WHERE ticket_id=?) RETURNING binding`,
    )
    .get(action, Date.now(), Number(id));
  if (grant) return internalAssignment(grant.binding);
}
