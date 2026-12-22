import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openWorkspaceDatabase } from "../../sdd/persistence/workspace-database.ts";
import { assembleBudgetedBrief, utf8Bytes } from "../../tickets/application/context/byte-budget.ts";
import {
  approve,
  commentTicket,
  createTicket,
  linkRevision,
  smartSearch,
  ticketBranchHistory,
  ticketBrief,
  updateTicket,
  // @ts-expect-error ticket-service is JavaScript
} from "../../tickets/application/ticket-service.mjs";
import { setOpenQuestions } from "../../tickets/application/ticket-service.mjs";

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

test("Slice 1 + Slice 2: ticket_brief aggregates gates, deltas, ancestors, siblings, and searches revision reasons", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sdd-ticket-brief-"));
  const db = openWorkspaceDatabase(join(dir, "workspace.sqlite"));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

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

  const brief = ticketBrief(db, task.id, { max_bytes: 24 * 1024 });
  assert.equal(brief.current_task.plan_version, 2);
  assert.equal(brief.current_task.plan_history_deltas.length, 2);
  assert.equal(brief.current_task.plan_history_deltas[0].version, 2);
  assert.deepEqual(brief.current_task.plan_history_deltas[0].diffs[0].added, ["- [ ] Validate idempotency-token"]);

  // Ancestor and sibling context are included in a single call.
  assert.equal(brief.branch_context.ancestors[0].id, group.id);
  assert.equal(brief.branch_context.siblings[0].id, sibling.id);
  assert.equal(brief.branch_context.siblings[0].answered_questions[0].answer, "Max 3 exponential retries.");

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


});

test("enhancement briefs retain exact citations and provenance from earlier feature work", () => {
  const directory = mkdtempSync(join(tmpdir(), "sdd-feature-brief-"));
  const db = openWorkspaceDatabase(join(directory, "workspace.sqlite"));
  try {
    const group = createTicket(db, { title: "Payments", type: "group" });
    const feature = createTicket(db, { title: "Refunds", type: "feature", parent_id: group.id });
    const earlier = createTicket(db, { title: "Initial refunds", type: "task", parent_id: feature.id });
    const evidence = createTicket(db, {
      title: "Refund review",
      type: "evidence",
      evidence_kind: "review",
      parent_id: earlier.id,
      source_url: "https://example.com/original-review",
      source_snapshot: "The original review allowed duplicate requests.",
      actor: "reviewer",
    });
    const original = evidence.knowledge_revisions[0];
    updateTicket(db, evidence.id, { source_url: "https://example.com/revised-review" });
    const decision = createTicket(db, {
      title: "Reject duplicate refunds",
      type: "decision",
      parent_id: feature.id,
      specification: "A duplicate request must never create another refund.",
    });
    const revised = decision.knowledge_revisions[0];
    linkRevision(db, decision.id, {
      from_revision_id: revised.revision_id,
      to_revision_id: original.revision_id,
      link_type: "contradicts",
    });
    assert.throws(
      () =>
        linkRevision(db, earlier.id, {
          from_revision_id: revised.revision_id,
          to_revision_id: original.revision_id,
          link_type: "contradicts",
        }),
      /source revision owned by the ticket/,
    );
    assert.throws(() => updateTicket(db, earlier.id, { type: "group", parent_id: "" }), /evidence tickets/);
    const enhancement = createTicket(db, { title: "Enhance refunds", type: "task", parent_id: feature.id });
    const brief = ticketBrief(db, enhancement.id, { max_bytes: 8192 });
    const knowledge = brief.branch_context.feature_knowledge;
    assert.equal(knowledge.feature_ticket_id, feature.id);
    assert.equal(knowledge.contradictions[0].to.revision_id, original.revision_id);
    assert.equal(knowledge.contradictions[0].to.stale, true);
    const revisions = knowledge.revisions.filter((row: { ticket_id: number }) => row.ticket_id === evidence.id);
    assert.equal(revisions.length, 2);
    assert.equal(revisions[0].snapshot.source_url, "https://example.com/revised-review");
    assert.equal(revisions[1].snapshot.source_url, "https://example.com/original-review");
    assert.equal(revisions[1].actor, "reviewer");
    assert.equal(ticketBranchHistory(db, evidence.id, { include_snapshots: true }).feature_knowledge.links.length, 1);
    assert.ok(utf8Bytes(brief) <= 8192);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
