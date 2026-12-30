import { redactSensitiveValue } from "../../../server/security/redaction.ts";
import { SddError } from "../../../cli/errors.mjs";
import { hashJson } from "../../application/content-hash.ts";
import { writeTransaction } from "../../persistence/transaction.ts";
import { appendTicketEvent } from "../../../tickets/persistence/ticket-history.ts";
import { ticketAgentContext } from "../../../tickets/application/context/agent-context.mjs";
import { checkedGraph, constraints } from "./conflict-check.mjs";
import { ticketBrief, ticketWithGuidance } from "../../../tickets/application/ticket-service.mjs";
import { PolicyDenial } from "../workflow/policy-denial.mjs";

const enrolled = "ticket.runtime_work_enrolled";
const delivered = "ticket.planning_context_delivered";
const planningResponseBytes = 12 * 1024;

export function isRuntimeWork(ticket) {
  return ticket.events.some(({ type }) => type === enrolled);
}

export function activePlanStep(ticket) {
  return ticket.plan_steps.find(({ status }) => status !== "completed") ?? null;
}

export function enrollRuntimeWork(db, ticket) {
  if (ticket.type === "task" && !isRuntimeWork(ticket)) {
    appendTicketEvent(db, ticket.id, enrolled, {}, "runtime");
  }
}

function assemble(db, id, { query, path, checkout }, pinSource) {
  return {
    ...ticketAgentContext(db, id, { query, path, checkout, role: "implementation" }, undefined, pinSource),
    // Planning evidence tracks plan inputs. Operational progress is available from the ticket brief.
    brief: ticketBrief(db, id, { max_bytes: 8192, view: pinSource ? "current" : "history", include_progress: false }),
  };
}

function graphEvidence(db, ticket) {
  const graph = checkedGraph(db, ticket.id);
  const document = db.prepare("SELECT document FROM ticket_knowledge_revisions WHERE id=?");
  return {
    feature_ticket_id: graph.feature_ticket_id,
    check: graph.check,
    graph_revisions: constraints(graph).map(({ id, revision_id }) => ({
      ticket_id: id,
      revision_id,
      snapshot: JSON.parse(document.get(revision_id).document),
    })),
  };
}

function graphDigest(graph) {
  return hashJson({
    scope: graph.check.scope_digest,
    feature: graph.feature_ticket_id,
    revisions: graph.graph_revisions.map(({ ticket_id, revision_id }) => [ticket_id, revision_id]),
  });
}

// Offsets count UTF-16 code units so clients can join the serialized JSON without re-encoding it.
function documentPage(graph, position, limit) {
  let { index, offset } = position;
  const documents = [];
  const graph_revisions = [];
  while (index < graph.graph_revisions.length) {
    const { ticket_id, revision_id, snapshot } = graph.graph_revisions[index];
    const body = JSON.stringify(redactSensitiveValue(snapshot));
    const ref = { ticket_id, revision_id };
    const remaining = limit - Buffer.byteLength(JSON.stringify({ documents, graph_revisions }));
    if (remaining < 256) break;
    let text = body.slice(offset, offset + remaining);
    while (Buffer.byteLength(JSON.stringify(text)) > remaining - 192) {
      text = text.slice(0, Math.floor(text.length / 2));
    }
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    documents.push({ ...ref, offset, text });
    if (offset === 0) graph_revisions.push(ref);
    offset += text.length;
    if (offset < body.length) break;
    index++;
    offset = 0;
  }
  const complete = index === graph.graph_revisions.length;
  return {
    evidence: { feature_ticket_id: graph.feature_ticket_id, graph_revisions, documents, complete },
    next: complete ? null : { index, offset },
  };
}

function boundedPlanningResponse(response) {
  const overBudget = () => Buffer.byteLength(JSON.stringify(response)) > planningResponseBytes;
  if (response.knowledge && overBudget()) {
    response.knowledge = { ...response.knowledge, results: [...response.knowledge.results], truncated: true };
    while (overBudget() && response.knowledge.results.length) response.knowledge.results.pop();
    if (overBudget()) response.brief = null;
    while (overBudget() && response.code.content.length) {
      response.code = {
        ...response.code,
        content: response.code.content.slice(0, Math.floor(response.code.content.length / 2)),
        truncated: true,
      };
    }
  }
  if (overBudget())
    throw new PolicyDenial("planning-evidence-over-budget", "Required planning evidence exceeds the response budget");
  return response;
}

export function deliverPlanningContext(db, id, options) {
  return writeTransaction(db, () => {
    const ticket = ticketWithGuidance(db, id);
    const managed = isRuntimeWork(ticket) || (!ticket.user_reviewed && process.env.SDD_AGENT_WORKFLOW === "work");
    if (managed && !isRuntimeWork(ticket)) enrollRuntimeWork(db, ticket);
    const context = assemble(db, id, options, managed);
    const digest = hashJson(context);
    const graph = managed ? graphEvidence(db, ticket) : null;
    const graph_digest = managed ? graphDigest(graph) : undefined;
    const continuing = options.after_event_id !== undefined;
    let position = { index: 0, offset: 0 };
    if (continuing) {
      const last = ticket.events.findLast(({ type }) => type === delivered);
      if (
        !managed ||
        !last?.payload.next ||
        last.id !== Number(options.after_event_id) ||
        last.payload.digest !== digest ||
        last.payload.graph_digest !== graph_digest ||
        last.payload.knowledge_revision_id !== context.ticket.revision_id
      ) {
        throw new PolicyDenial(
          "planning-continuation-stale",
          "Invalid or stale planning continuation. Reload planning context",
        );
      }
      position = last.payload.next;
    }
    const page = managed ? documentPage(graph, position, continuing ? 11000 : 2304) : null;
    const event_id = appendTicketEvent(
      db,
      ticket.id,
      delivered,
      {
        checkout: context.code.checkout,
        path: context.code.path,
        query: options.query,
        head: context.code.head,
        branch: context.code.branch || "detached HEAD",
        source_digest: hashJson(context.code),
        graph_digest,
        next: page?.next,
        digest,
      },
      "runtime",
    );
    if (!managed) return { ...context, event_id };
    return boundedPlanningResponse({
      ...(continuing ? { ticket_id: id } : context),
      check: graph.check,
      planning_evidence: page.evidence,
      event_id,
    });
  });
}

function reloadContext(db, ticket, evidence) {
  try {
    return assemble(db, ticket.id, evidence, true);
  } catch (error) {
    if (!(error instanceof SddError)) throw error;
    throw new PolicyDenial("planning-source-unavailable", `Planning provenance is unavailable: ${error.message}`);
  }
}

// A human approving the displayed plan can refresh its inputs. This is not an
// agent delivery and cannot authorize another plan edit or finish a partial read.
export function checkApprovalContext(db, ticket, version) {
  if (version === undefined) return requirePlanningContext(db, ticket);
  if (version !== ticket.plan_version)
    throw new PolicyDenial("plan-version-stale", "Plan version changed. Reload the ticket and review the latest plan.");
  if (!isRuntimeWork(ticket)) return;
  const delivery = ticket.events.findLast(({ type }) => type === delivered);
  if (!delivery?.payload.graph_digest || delivery.payload.next !== null) return requirePlanningContext(db, ticket);
  const graph = graphEvidence(db, ticket);
  const context = reloadContext(db, ticket, delivery.payload);
  appendTicketEvent(
    db,
    ticket.id,
    "ticket.approval_context_checked",
    {
      plan_version: version,
      planning_event_id: delivery.id,
      head: context.code.head,
      source_digest: hashJson(context.code),
      graph_digest: graphDigest(graph),
      digest: hashJson(context),
    },
    "runtime",
  );
}

export function requirePlanningContext(db, ticket) {
  if (!isRuntimeWork(ticket)) return;
  const graph = graphEvidence(db, ticket);
  const evidence = ticket.events.findLast(({ type }) => type === delivered)?.payload;
  if (!evidence?.graph_digest || evidence.knowledge_revision_id !== ticket.knowledge_revisions[0]?.revision_id) {
    throw new PolicyDenial(
      "planning-context-required",
      "Load current graph and tracked-source planning context for this ticket before changing or approving its plan",
    );
  }
  if (graphDigest(graph) !== evidence.graph_digest) {
    throw new PolicyDenial(
      "planning-evidence-stale",
      "Exact graph evidence changed; reload planning context before changing or approving the plan",
    );
  }
  if (evidence.next !== null) {
    throw new PolicyDenial(
      "planning-evidence-incomplete",
      "Planning evidence is incomplete. Continue with the last planning event ID",
    );
  }
  const context = reloadContext(db, ticket, evidence);
  if (evidence.source_digest !== hashJson(context.code)) {
    throw new PolicyDenial(
      "planning-source-stale",
      "Tracked source changed; reload planning context before changing or approving the plan",
    );
  }
  if (evidence.digest !== hashJson(context)) {
    throw new PolicyDenial(
      "planning-context-stale",
      "Planning context changed; reload it before changing or approving the plan",
    );
  }
}
