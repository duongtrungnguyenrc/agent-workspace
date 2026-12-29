import { isRuntimeWork } from "./context/planning-context.mjs";
import { realpathSync, existsSync, lstatSync } from "node:fs";
import { resolve, relative, dirname, sep } from "node:path";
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
import { ticketWithGuidance } from "../../tickets/application/ticket-service.mjs";
import { guardConflict } from "./context/conflict-check.mjs";
import { PolicyDenial } from "./workflow/policy-denial.mjs";
import { readAgentPolicy } from "../../tickets/application/agent-policy.mjs";
import { writeTransaction } from "../persistence/transaction.ts";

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
  const { agentType, sessionId } = identity(session);
  db.prepare(
    "UPDATE runtime_auto_assignments SET lease_expires=?,operation=NULL WHERE agent_type=? AND session_id=?",
  ).run(Date.now(), agentType, sessionId);
}

// Only a fresh user prompt can confirm a pending action. The retry must reconstruct the same scope.
export function continuePrompt(db, session, prompt) {
  if (!session?.id || typeof prompt !== "string") return;
  const key = owner(session);
  const pending = db.prepare("SELECT * FROM runtime_continuations WHERE owner=? AND expires>?").get(key, Date.now());
  if (!pending) return;
  const answer = prompt.trim().match(/^(?:continue|yes|tiếp tục|đồng ý|có)(?:\s+SDD-(\d+))?[.!]?$/iu);
  if (!answer || (answer[1] && Number(answer[1]) !== pending.scope)) {
    db.prepare("DELETE FROM runtime_continuations WHERE owner=?").run(key);
    return;
  }
  db.prepare("UPDATE runtime_continuations SET confirmed=1 WHERE owner=? AND fingerprint=?").run(
    key,
    pending.fingerprint,
  );
  return { ticket_id: pending.scope, next_action: "Retry the same local action once. Recheck the current scope." };
}

function confirmOnce(db, key, id, details, reason) {
  db.prepare("DELETE FROM runtime_continuations WHERE expires<=?").run(Date.now());
  const fingerprint = hashJson(details);
  if (
    db
      .prepare(
        "DELETE FROM runtime_continuations WHERE owner=? AND scope=? AND fingerprint=? AND confirmed=1 AND expires>?",
      )
      .run(key, id, fingerprint, Date.now()).changes
  )
    return;
  db.prepare("INSERT OR REPLACE INTO runtime_continuations(owner,scope,fingerprint,expires) VALUES (?,?,?,?)").run(
    key,
    id,
    fingerprint,
    Date.now() + 300000,
  );
  throw new PolicyDenial(
    "confirm-continuation",
    reason +
      " Ask the user whether to continue SDD-" +
      id +
      ". On a yes in this session retry the identical action within five minutes.",
  );
}

function repository(path) {
  const workspace = realpathSync.native(workspaceRoot);
  const directory = realpathSync.native(resolve(workspace, path || "."));
  if (directory !== workspace && !directory.startsWith(workspace + sep)) fail("Checkout outside workspace");
  const [root, head, branch] = contextGit(directory, "rev-parse", "--show-toplevel", "HEAD", "--abbrev-ref", "HEAD")
    .trimEnd()
    .split(/\r?\n/);
  if (!head || branch === "HEAD" || !(root === workspace || root.startsWith(workspace + sep)))
    fail("Use a workspace Git branch");
  const checkout = relative(workspace, root).split(sep).join("/") || ".";
  const worktree = checkout.match(/^source\/\.worktrees\/SDD-(\d+)\/([^/]+)$/i);
  const branchId = branch.match(/(?:^|\/)sdd-(\d+)(?:[-/]|$)/i)?.[1];
  if (worktree && branchId && worktree[1] !== branchId) fail("Ticket branch and worktree disagree");
  return {
    root,
    branch,
    head,
    checkout,
    scope: Number(worktree?.[1] ?? branchId) || null,
    project: worktree ? "source/" + worktree[2] : checkout,
  };
}

function plan(db, id) {
  const ticket = ticketWithGuidance(db, id);
  if (
    ticket.type !== "task" ||
    !ticket.user_reviewed ||
    !ticket.approved_knowledge_revision_id ||
    ticket.approved_knowledge_revision_id !== ticket.knowledge_revisions[0]?.revision_id ||
    ["hold", "closed", "cancelled"].includes(ticket.status)
  )
    fail("Resume an approved current task before continuing");
  const approval = ticket.events.findLast((e) => e.type === "ticket.approved");
  const source = ticket.events.findLast(
    (e) => e.type === "ticket.planning_context_delivered" && e.id < approval?.id,
  )?.payload;
  if (!source || source.next) fail("Load complete tracked planning context and approve the plan");
  const files = new Set([source.path]);
  for (const match of ticket.execution_plan.matchAll(/`([\w./-]+\.[\w-]+)`/g)) {
    const path = match[1].startsWith(source.checkout + "/") ? match[1].slice(source.checkout.length + 1) : match[1];
    if (!path.split("/").some((p) => ["", ".", "..", ".git"].includes(p))) files.add(path);
  }
  return { ticket, source, files, approval: approval.id };
}

function checkoutForTask(db, id, source) {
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

function candidates(db, repo, requested) {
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
  const result = [];
  for (const { id } of ids) {
    if (requested && id !== requested) continue;
    const source = db
      .prepare(
        "SELECT json_extract(payload,'$.checkout') checkout FROM ticket_events WHERE ticket_id=? AND type='ticket.planning_context_delivered' AND id<(SELECT max(id) FROM ticket_events WHERE ticket_id=? AND type='ticket.approved') ORDER BY id DESC LIMIT 1",
      )
      .get(id, id);
    if (![repo.project, repo.checkout].includes(source?.checkout)) continue;
    const item = plan(db, id);
    guardConflict(db, item.ticket, "assign");
    result.push(item);
  }
  if (!result.length) fail("Ask which approved task belongs to this checkout and resume it");
  return result;
}

function localCommit(db, key, repo, items, request) {
  const { root, branch, head } = repo;
  const staged = contextGit(root, "diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", "--");
  const paths = staged.split("\0").filter((_, i) => i % 2);
  if (!paths.length) fail("Stage the intended files before a local commit");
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

function localEdit(db, key, repo, request, items) {
  const paths = request.classification.paths;
  const allowed = new Set(items.flatMap((i) => [...i.files]));
  if (!paths?.length || paths.some((p) => !allowed.has(p))) fail("Edit only the files listed in the approved plan");
  for (const path of paths) {
    let current = repo.root;
    for (const part of path.split("/")) {
      current = resolve(current, part);
      if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) fail("Symlinks are outside the assignment");
    }
  }
  const id = items.length === 1 ? items[0].ticket.id : repo.scope;
  confirmOnce(
    db,
    key,
    id,
    [repo, items.map((i) => i.approval), paths, request.tool.name, request.tool.input],
    "No pinned native TDD policy. Continue this local edit only, without verification or publication rights?",
  );
  return {
    id,
    local: true,
    context: {
      scope: id,
      mode: "local-only",
      paths,
      next_action: "Run native tests. Configure the TDD policy before managed verification.",
    },
  };
}

function assignmentRow(db, id, role) {
  return db
    .prepare(
      `SELECT a.*,r.owner,r.branch FROM ticket_agent_assignments a LEFT JOIN runtime_auto_assignments r ON r.assignment_id=a.id AND r.binding=a.token_hash WHERE a.ticket_id=? AND a.role=?`,
    )
    .get(id, role);
}

export function autoPreflight(db, request) {
  const { session, tool, classification, action, id } = request;
  const key = owner(session);
  const role = roleFor(action);
  const existing = id && assignmentRow(db, id, role);
  const cwd = resolve(workspaceRoot, tool.cwd || ".", tool.input?.workdir || ".");
  const target = classification.paths?.[0];
  let base = classification.directory ? resolve(cwd, classification.directory) : cwd;
  if (action === "edit" && typeof target === "string") {
    base = dirname(resolve(cwd, target));
    while (!existsSync(base) && dirname(base) !== base) base = dirname(base);
  }
  if (id && !classification.external) {
    const source = plan(db, id).source;
    base = existing?.checkout ?? (cwd !== resolve(workspaceRoot) ? cwd : checkoutForTask(db, id, source));
  }
  const repo = repository(base);
  if (!id && !repo.scope) {
    const active = db
      .prepare(
        "SELECT a.ticket_id FROM ticket_agent_assignments a JOIN runtime_auto_assignments r ON r.binding=a.token_hash WHERE r.owner=? AND a.checkout=? AND r.branch=? AND a.role=?",
      )
      .all(key, repo.checkout, repo.branch, role);
    if (active.length === 1) repo.scope = active[0].ticket_id;
  }
  let items = candidates(db, repo, id);
  if (action === "local-commit") return localCommit(db, key, repo, items, request);
  if (action === "edit") {
    const physical = realpathSync.native(workspaceRoot);
    classification.paths = classification.paths.map((p) => {
      const absolute = resolve(cwd, p);
      const file = absolute.startsWith(workspaceRoot + sep)
        ? resolve(physical, relative(workspaceRoot, absolute))
        : absolute;
      return relative(repo.root, file).split(sep).join("/");
    });
  }
  if (
    action === "edit" &&
    items.every(
      (i) =>
        isRuntimeWork(i.ticket) &&
        !db.prepare("SELECT 1 FROM ticket_agent_assignments WHERE ticket_id=?").get(i.ticket.id),
    ) &&
    !readAgentPolicy(repo.root).tdd
  ) {
    return localEdit(db, key, repo, request, items);
  }
  if (items.length > 1) {
    const matches = items.filter((i) => classification.paths?.every((path) => i.files.has(path)));
    items = matches.length === 1 ? matches : items.filter((i) => assignmentRow(db, i.ticket.id, role)?.owner === key);
  }
  if (items.length !== 1) fail("Ask which task to continue and start that task by ID");
  const { ticket, source, files, approval } = items[0];
  const row = assignmentRow(db, ticket.id, role);
  if (
    row &&
    row.approval_event_id === approval &&
    (row.checkout !== repo.checkout || (row.branch && row.branch !== repo.branch))
  )
    fail("Resume the assigned branch and checkout");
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
    const policy = readAgentPolicy(repo.root);
    for (const file of policy.tdd?.testFiles ?? []) files.add(file);
    if (isRuntimeWork(ticket) && !policy.tdd)
      fail(
        `No TDD policy in ${repo.checkout}. Ask whether to proceed locally. Submit the planned edit for confirmation, without marking the task started.`,
      );
    const command = process.env.SDD_REVIEW_COMMAND;
    if (role === "review" && !command)
      fail("Configure the trusted project verifier in SDD_REVIEW_COMMAND before review");
    if (role === "review" && !command.trimStart().startsWith("["))
      fail("Use a JSON argument array for the trusted verifier");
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
  try {
    context = resume(row?.owner === key && row.approval_event_id === approval);
  } catch (error) {
    if (error.message !== "Native agent session must start or resume first") throw error;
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
