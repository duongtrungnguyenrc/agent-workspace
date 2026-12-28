import { constraintIssues } from "../../../tickets/application/context/constraint-overlap.ts";
import { currentGraph } from "../../../tickets/application/context/current-graph.ts";
import { hashJson } from "../../application/content-hash.ts";
import { redactSensitiveValue } from "../../../server/security/redaction.ts";
import { fail } from "../../../cli/errors.mjs";
import { writeTransaction } from "../../persistence/transaction.ts";
import { PolicyDenial } from "../workflow/policy-denial.mjs";
import { isRuntimeWork, requirePlanningContext } from "./planning-context.mjs";
import { ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";

function deny(reason, message) {
  throw new PolicyDenial(reason, message);
}

export function checkedGraph(db, id) {
  const graph = currentGraph(db, id);
  const check = graph.check;
  if (check.state !== "clear")
    deny(
      check.open ? "conflict-open" : "conflict-evidence-incomplete",
      `Unresolved graph conflict (${check.state}). ${check.open ? `Use ticket_conflict_context with id=${id}, conflict_id=${check.conflict_ids[0]}, scope_digest=${check.scope_digest}` : check.issues ? "Review conflicting constraint revisions " + JSON.stringify(check.issues) : "Check scope and supersession cycles"}`,
    );
  return graph;
}

function pair(db, id, args) {
  const graph = currentGraph(db, id);
  const link = graph.conflicts.find((c) => c.id === Number(args.conflict_id));
  if (!link || args.scope_digest !== graph.check.scope_digest)
    deny("conflict-check-stale", "Stale conflict scope. Refresh current knowledge");
  const a = graph.versions.get(link.a),
    b = graph.versions.get(link.b);
  return { link, a, b, key: [id, link.id, args.scope_digest] };
}

export function conflictContext(db, id, args) {
  return writeTransaction(db, () => {
    const { link, a, b, key } = pair(db, id, args);
    const refs = [...new Set([link.source, link.target, a, b])];
    const read = db.prepare("SELECT ticket_id, document FROM ticket_knowledge_revisions WHERE id=?");
    const evidence = refs.map((revision_id) => {
      const row = read.get(revision_id);
      if (!row) fail("Missing conflict evidence");
      const snapshot = JSON.parse(row.document);
      return {
        id: row.ticket_id,
        revision_id,
        title: snapshot.title,
        body: snapshot.specification || snapshot.raw_requirement || snapshot.source_snapshot,
        ...(snapshot.execution_plan && { plan: snapshot.execution_plan }),
      };
    });
    const body = JSON.stringify(redactSensitiveValue(evidence));
    const offset = Number(args.offset ?? 0);
    const prior = db
      .prepare("SELECT next_offset FROM ticket_conflict_reads WHERE ticket_id=? AND link_id=? AND digest=?")
      .get(...key);
    if (!Number.isSafeInteger(offset) || offset < 0 || (offset !== 0 && offset !== prior?.next_offset))
      fail("Invalid conflict evidence offset");
    let text = body.slice(offset, offset + 3500);
    while (Buffer.byteLength(JSON.stringify(text)) > 3500) text = text.slice(0, Math.floor(text.length / 2));
    text = text.replace(/[\uD800-\uDBFF]$/, "");
    const next = offset + text.length === body.length ? null : offset + text.length;
    db.prepare(
      `INSERT INTO ticket_conflict_reads(ticket_id,link_id,digest,next_offset) VALUES(?,?,?,?)
       ON CONFLICT(ticket_id,link_id,digest) DO UPDATE SET next_offset=excluded.next_offset`,
    ).run(...key, next ?? -1);
    return {
      id,
      conflict_id: link.id,
      scope_digest: key[2],
      type: link.link_type,
      endpoints: [link.source, link.target],
      heads: [a, b],
      offset,
      text,
      next_offset: next,
    };
  });
}

export function resolveConflict(db, id, args) {
  if (
    process.env.SDD_AGENT_WORKFLOW ||
    process.env.SDD_AGENT_TICKET_ID ||
    process.env.SDD_ASSIGNMENT_TOKEN ||
    args.actor
  )
    deny("conflict-resolution-forbidden", "Conflict resolution requires the local user outside the agent session");
  return writeTransaction(db, () => {
    const key = [id, Number(args.conflict_id), args.scope_digest];
    const winner = Number(args.winner);
    const reason = args.reason?.trim();
    if (!reason || reason.length < 8) fail("A conflict resolution reason is required");
    const read = db
      .prepare(
        "SELECT impact FROM ticket_conflict_reads WHERE ticket_id=? AND link_id=? AND digest=? AND next_offset=-1",
      )
      .get(...key);
    if (!read?.impact) fail("Read both sides and assess conflict impact before resolution");
    const prior = db
      .prepare(
        "SELECT id FROM ticket_conflict_resolutions WHERE link_id=? AND winner=? AND reason=? AND scope_digest=?",
      )
      .get(key[1], winner, reason, key[2]);
    if (prior) return prior;
    const { link, a, b } = pair(db, id, args);
    if (![a, b].includes(winner)) fail("Select a current conflict endpoint");
    const result = db
      .prepare(
        `INSERT INTO ticket_conflict_resolutions(link_id,source_head,target_head,winner,reason,scope_digest)
      VALUES(?,?,?,?,?,?)`,
      )
      .run(link.id, a, b, winner, reason, key[2]);
    return { id: result.lastInsertRowid };
  });
}

export function constraints(graph) {
  return graph.heads.filter((h) => ["requirement", "decision"].includes(h.type) && !graph.retired.has(h.revision_id));
}

function candidate(ticket, fields) {
  return hashJson([fields.specification ?? ticket.specification, fields.execution_plan ?? ticket.execution_plan]);
}

function save(db, ticket, graph, action, proposal, evidence) {
  db.prepare(
    `INSERT OR IGNORE INTO ticket_conflict_checks(ticket_id,revision_id,action,scope_digest,candidate,evidence)
    VALUES(?,?,?,?,?,?)`,
  ).run(ticket.id, graph.versions.get(ticket.id), action, graph.check.scope_digest, proposal, JSON.stringify(evidence));
}

export function assessConflict(db, id, args) {
  return writeTransaction(db, () => {
    if (args.conflict_id !== undefined) {
      const { key } = pair(db, id, args);
      if (!(args.impact?.trim().length >= 12)) fail("Describe the conflicting behavior and impact");
      const result = db
        .prepare(
          `UPDATE ticket_conflict_reads SET impact=? WHERE ticket_id=? AND link_id=? AND digest=? AND next_offset=-1`,
        )
        .run(redactSensitiveValue(args.impact.trim()), ...key);
      if (!result.changes) fail("Incomplete conflict evidence. Read both sides first");
      return { state: "needs_review", next: "local user resolution" };
    }
    const ticket = ticketWithGuidance(db, id);
    if (!isRuntimeWork(ticket)) fail("Conflict assessment requires a managed task");
    requirePlanningContext(db, ticket);
    const graph = checkedGraph(db, id);
    const required = constraints(graph);
    let checks = args.checks;
    if (typeof checks === "string") {
      try {
        checks = JSON.parse(checks);
      } catch {
        fail("Expected JSON checks");
      }
    }
    if (!Array.isArray(checks) || checks.length !== required.length) fail("Incomplete conflict assessment");
    const proposed = [args.specification ?? ticket.specification, args.execution_plan ?? ticket.execution_plan].join(
      "\n",
    );
    const cites = (quote, body) =>
      typeof quote === "string" &&
      quote.trim().length >= Math.min(8, body.trim().length) &&
      quote.trim().length > 0 &&
      quote.length <= 240 &&
      redactSensitiveValue(body).includes(quote);
    for (const row of required) {
      const item = checks.find((c) => c?.revision_id === row.revision_id);
      if (
        !item ||
        item.field !== row.field ||
        item.outcome !== "compatible" ||
        typeof item.reason !== "string" ||
        item.reason.trim().length < 12
      )
        fail(
          `Conflict assessment requires a specific comparison to revision ${row.revision_id} field ${row.field}. Clarify any uncertainty`,
        );
      if (!cites(item.quote, row.field === "title" ? row.title : row.body) || !cites(item.proposal_quote, proposed))
        fail("Conflict assessment citation missing or not found in source and proposal");
    }
    if (constraintIssues([...required, { revision_id: graph.versions.get(id), body: proposed }]).length)
      fail("Proposed constraints conflict with the graph. Clarify or revise the proposal");
    const proposal = candidate(ticket, args);
    save(db, ticket, graph, "assess", proposal, redactSensitiveValue(checks));
    return { state: "clear", candidate: proposal, scope_digest: graph.check.scope_digest };
  });
}

export function guardConflict(db, ticket, action, fields = {}, actor = {}) {
  if (!isRuntimeWork(ticket)) return;
  const graph = checkedGraph(db, ticket.id);
  const proposal = candidate(ticket, fields);
  if (
    action === "write" &&
    constraintIssues([
      {
        revision_id: ticket.id,
        body: [fields.specification ?? ticket.specification, fields.execution_plan ?? ticket.execution_plan].join("\n"),
      },
    ]).length
  )
    fail("Inconsistent proposed constraints");
  const prior = db
    .prepare(
      `SELECT id FROM ticket_conflict_checks WHERE ticket_id=? AND revision_id=?
    AND action='assess' AND scope_digest=? AND candidate=?`,
    )
    .get(ticket.id, graph.versions.get(ticket.id), graph.check.scope_digest, proposal);
  if (action !== "intake" && constraints(graph).length && !prior)
    deny(
      "conflict-check-required",
      "Current conflict assessment required. Read all planning pages and call ticket_conflict_assess for this candidate",
    );
  if (db.isTransaction)
    save(db, ticket, graph, action, proposal, {
      assessment: prior?.id,
      stage: ticket.status,
      policy: 1,
      step: ticket.plan_steps?.find((s) => s.status !== "completed")?.position,
      approval: ticket.approved_knowledge_revision_id,
      ...actor,
    });
  return prior?.id;
}

export function carryAssessment(db, ticket, assessment) {
  if (!assessment) return;
  const graph = checkedGraph(db, ticket.id);
  save(db, ticket, graph, "assess", candidate(ticket, {}), { previous: assessment });
}
