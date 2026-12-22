import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";
import { createLocalProjectAuthority } from "../../sdd/persistence/local-project-authority.ts";
import { createKnowledgeEntityStore } from "../../sdd/persistence/knowledge-entities.ts";
import { createKnowledgeAssertionStore } from "../../sdd/persistence/knowledge-assertions.ts";
import { createKnowledgeProvenanceStore } from "../../sdd/persistence/knowledge-provenance.ts";
import { createSourceImports } from "../../sdd/persistence/source-imports.ts";
import { assembleBudgetedBrief, utf8Bytes } from "../../tickets/application/context/byte-budget.ts";
import {
  approve,
  commentTicket,
  createTicket,
  deleteTicket,
  linkKnowledge,
  listKnowledgeLinks,
  smartSearch,
  ticketBranchHistory,
  ticketBrief,
  unlinkKnowledge,
  updateTicket,
  // @ts-expect-error ticket-service is JavaScript
} from "../../tickets/application/ticket-service.mjs";
import { setOpenQuestions } from "../../tickets/application/ticket-service.mjs";

function seedProjectAuthority(db: ReturnType<typeof openWorkspaceDatabase>, projectId: string) {
  const authority = createLocalProjectAuthority(db);
  const dummyRef = JSON.stringify({ id: projectId, revision: 1, contentHash: "a".repeat(64) });
  db.prepare("INSERT INTO sdd_projects(id, policy, configuration) VALUES (?, ?, ?)").run(projectId, dummyRef, dummyRef);
  db.prepare("INSERT INTO sdd_local_actors(id, kind) VALUES (?, 'human')").run(`${projectId}:human:owner`);
  db.prepare("INSERT INTO sdd_project_memberships(project_id, actor_id, role) VALUES (?, ?, 'approver')").run(
    projectId,
    `${projectId}:human:owner`,
  );
  db.prepare("INSERT INTO sdd_project_memberships(project_id, actor_id, role) VALUES (?, ?, 'developer')").run(
    projectId,
    `${projectId}:human:owner`,
  );
  return authority;
}

test("UTF-8 budget engine enforces byte limits, compacts L1 when oversized, and emits omission manifest", () => {
  const brief = assembleBudgetedBrief({
    ticketId: 1,
    maxBytes: 4096,
    gates: {
      workflow_reason: "Pending feedback",
      pending_feedback: [
        {
          event_id: 1,
          type: "ticket.user_commented",
          actor: "user",
          text: "Kiểm tra idempotency key và tránh xử lý trùng lặp giao dịch thanh toán! ".repeat(20),
          created_at: "2026-12-20T00:00:00.000Z",
        },
      ],
      unanswered_questions: [],
    },
    currentTask: {
      specification: "Spec nội dung rất dài ".repeat(300),
      execution_plan: "- [ ] Step 1\n".repeat(100),
      plan_steps: [{ position: 1, title: "Step 1", status: "pending" }],
      plan_history_deltas: [
        { version: 1, reasons: [], diffs: [] },
        { version: 2, reasons: [{ text: "Latest rationale" }], diffs: [] },
      ],
      commits: [{ commit_hash: "abc123def456" }],
    },
    branchContext: {
      ancestors: [{ id: 10, title: "Ancestor" }],
      siblings: [{ id: 11, title: "Sibling" }],
      children: [],
      source_evidence: [],
    },
    knowledge: {
      confirmed: [{ ref: { id: "dec-1" }, statement: "Payments must be idempotent" }],
      stale_warnings: [],
      inferred: [],
      candidate_links: [],
    },
  });
  assert.ok(brief.manifest.used_bytes <= 4096, `used_bytes=${brief.manifest.used_bytes}`);
  assert.equal(brief.manifest.truncated, true);
  assert.ok(brief.manifest.omitted.length > 0);
  assert.ok(brief.manifest.next_calls.length > 0);
  assert.equal(utf8Bytes(brief), brief.manifest.used_bytes);
});

test("Slice 1 + Slice 2: ticket_brief aggregates gates, deltas, ancestors, siblings, confirmed KG vs candidates, and search hits revision reasons", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sdd-ticket-brief-"));
  const db = openWorkspaceDatabase(join(dir, "workspace.sqlite"));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Create Engine KG project with confirmed decision + source + unrelated keyword candidate entity.
  const project = "payments";
  seedProjectAuthority(db, project);
  const sources = createSourceImports(db);
  const entities = createKnowledgeEntityStore(db);
  const assertions = createKnowledgeAssertionStore(db);
  const provenance = createKnowledgeProvenanceStore(db);
  const src = sources.manual(project, {
    key: "pay-spec",
    title: "Payment Spec",
    text: "Payments must be idempotent using keys.",
  });
  const decision = entities.create(project, {
    schemaVersion: 0,
    id: "pay-idempotency",
    kind: "decision",
    name: "Payment Idempotency",
    description: "All payment mutations require Idempotency-Key header.",
    sources: [src.snapshot.ref],
  });
  const candidate = entities.create(project, {
    schemaVersion: 0,
    id: "payment-metrics-module",
    kind: "module",
    name: "Payment metrics collector",
    description: "Unlinked candidate matched by keyword only.",
    sources: [src.snapshot.ref],
  });
  assertions.confirmVisibleClaim(project, `${project}:human:owner`, {
    id: "claim-pay-idem",
    proposal: {
      schemaVersion: 0,
      subject: decision.ref,
      statement: "Duplicate payment requests must return cached outcome.",
      truthDomain: "intent",
      provenance: [{ snapshot: src.snapshot.ref, locator: "file:pay-spec" }],
    },
  });
  assert.ok(provenance.isCurrentVisible(project, src.snapshot.ref));
  assert.ok(candidate.ref.id);

  // Create Workspace ticket branch: group -> sibling task + target task.
  const group = createTicket(db, {
    type: "group",
    title: "Payment Reliability",
    specification: "Keep payment flows safe under gateway retries.",
  });
  const sibling = createTicket(db, {
    type: "task",
    parent_id: group.id,
    title: "Payment Retry API",
    execution_plan: "- [ ] Add retry header",
  });
  setOpenQuestions(db, sibling.id, {
    category: "requirement",
    questions: "- How many retry attempts?",
  });
  setOpenQuestions(db, sibling.id, {
    category: "requirement",
    question: "1",
    answer: "Max 3 exponential retries.",
    actor: "user",
  });
  approve(db, sibling.id, "user");

  const task = createTicket(db, {
    type: "task",
    parent_id: group.id,
    title: "Implement payment handler",
    specification: "Handle payment requests safely.",
    execution_plan: "- [ ] Parse payload\n- [ ] Persist payment",
  });
  commentTicket(db, task.id, {
    actor: "user",
    comment: "Enforce idempotency-token uniqueness for 24h",
  });
  updateTicket(db, task.id, {
    actor: "agent",
    execution_plan: "- [ ] Parse payload\n- [ ] Validate idempotency-token\n- [ ] Persist payment",
  });

  // Explicitly link decision entity to the task.
  const link = linkKnowledge(db, task.id, {
    project_id: project,
    entity_id: decision.ref.id,
    link_type: "constrained_by",
    actor: "user",
  });
  assert.equal(link.link_status, "explicit");
  assert.equal(listKnowledgeLinks(db, task.id).length, 1);

  const brief = ticketBrief(db, task.id, { max_bytes: 24 * 1024 });
  assert.equal(brief.current_task.plan_version, 2);
  assert.equal(brief.current_task.plan_history_deltas.length, 2);
  assert.equal(brief.current_task.plan_history_deltas[0].version, 2);
  assert.deepEqual(brief.current_task.plan_history_deltas[0].diffs[0].added, ["- [ ] Validate idempotency-token"]);

  // Ancestor and sibling context are included in a single call.
  assert.equal(brief.branch_context.ancestors[0].id, group.id);
  assert.equal(brief.branch_context.siblings[0].id, sibling.id);
  assert.equal(brief.branch_context.siblings[0].answered_questions[0].answer, "Max 3 exponential retries.");

  // Layer 4: confirmed KG decision + claim appear in confirmed; keyword match stays candidate_links!
  assert.ok(brief.knowledge.confirmed.some((item) => item.ref.id === "claim-pay-idem"));
  assert.ok(brief.knowledge.candidate_links.some((item) => item.entity_id === candidate.ref.id));
  assert.ok(!brief.knowledge.confirmed.some((item) => item.ref.id === candidate.ref.id));

  // Search finds task by revision reason excerpt (not in title/spec/plan)!
  const searchRes = smartSearch(db, { _: ["smart-search", "idempotency-token uniqueness"] });
  assert.ok(
    searchRes.results.some(
      (r: { ticket: { id: number }; matched_fields: string[] }) =>
        r.ticket.id === task.id && r.matched_fields.includes("revision_reasons"),
    ),
  );

  // Branch history returns the connected subtree.
  const bh = ticketBranchHistory(db, task.id, { depth: 2, filter: "decisions" });
  assert.deepEqual(bh.branch_ticket_ids, [group.id, sibling.id, task.id]);
  assert.ok(bh.events.length >= 3);

  // Unlink and delete clean up ticket_knowledge_links cleanly.
  assert.equal(unlinkKnowledge(db, task.id, { project_id: project, entity_id: decision.ref.id }).removed, 1);
  assert.equal(listKnowledgeLinks(db, task.id).length, 0);
  linkKnowledge(db, task.id, { project_id: project, entity_id: decision.ref.id, link_type: "relates_to" });
  deleteTicket(db, task.id, { actor: "user" });
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM ticket_knowledge_links WHERE ticket_id = ?").get(task.id)?.count,
    0,
  );
});
