import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBranchLifetime, classifyEventCategory } from "../../../../ui/src/lib/branch-history.ts";
import type { BranchHistoryResponse } from "../../../../ui/src/types/kanban.ts";

const sample: BranchHistoryResponse = {
  tickets: [
    {
      id: 2,
      parent_id: null,
      title: "Checkout reliability",
      type: "group",
      kind: null,
      status: "open",
      user_reviewed: false,
      plan_version: 1,
      pending_feedback_count: 0,
      created_at: "2026-12-20T09:00:00.000Z",
      updated_at: "2026-12-20T09:00:00.000Z",
      plan_history: [
        {
          id: 1,
          version: 1,
          actor: "agent",
          created_at: "2026-12-20T09:00:00.000Z",
          kinds: ["specification"],
          revision_ids: [1],
          approved: false,
          rationale: null,
          reasons: [],
          legacy_untracked: false,
        },
      ],
      pending_feedback: [],
    },
    {
      id: 4,
      parent_id: 2,
      title: "Webhook handler",
      type: "task",
      kind: "feature",
      status: "open",
      user_reviewed: false,
      plan_version: 2,
      pending_feedback_count: 1,
      created_at: "2026-12-20T09:10:00.000Z",
      updated_at: "2026-12-20T10:30:00.000Z",
      plan_history: [
        {
          id: 2,
          version: 1,
          actor: "agent",
          created_at: "2026-12-20T09:10:00.000Z",
          kinds: ["execution_plan"],
          revision_ids: [2],
          approved: false,
          rationale: null,
          reasons: [],
          legacy_untracked: false,
        },
        {
          id: 3,
          version: 2,
          actor: "agent",
          created_at: "2026-12-20T09:40:00.000Z",
          kinds: ["execution_plan"],
          revision_ids: [3],
          approved: false,
          rationale: "Split retry queue",
          reasons: [
            {
              kind: "feedback",
              event_id: 12,
              type: "ticket.user_commented",
              actor: "user",
              text: "Persist idempotency keys for 24h",
              created_at: "2026-12-20T09:20:00.000Z",
            },
            {
              kind: "rationale",
              event_id: null,
              type: "agent.rationale",
              actor: "agent",
              text: "Split retry queue",
              created_at: "2026-12-20T09:40:00.000Z",
            },
          ],
          legacy_untracked: false,
        },
      ],
      revisions: [
        {
          id: 2,
          ticket_id: 4,
          version_id: 2,
          kind: "execution_plan",
          content: "- [ ] Plan v1",
          created_at: "2026-12-20T09:10:00.000Z",
        },
        {
          id: 3,
          ticket_id: 4,
          version_id: 3,
          kind: "execution_plan",
          content: "- [ ] Persist keys for 24h\n- [ ] Split retry queue",
          created_at: "2026-12-20T09:40:00.000Z",
        },
      ],
      pending_feedback: [
        {
          event_id: 15,
          type: "ticket.plan_changes_requested",
          actor: "user",
          text: "Add DLQ fallback on 503",
          created_at: "2026-12-20T10:30:00.000Z",
        },
      ],
    },
  ],
  events: [
    {
      id: 10,
      ticket_id: 2,
      ticket_title: "Checkout reliability",
      ticket_type: "group",
      type: "ticket.created",
      actor: "user",
      payload: { title: "Checkout reliability", type: "group" },
      created_at: "2026-12-20T09:00:00.000Z",
    },
    {
      id: 11,
      ticket_id: 4,
      ticket_title: "Webhook handler",
      ticket_type: "task",
      type: "ticket.created",
      actor: "agent",
      payload: { title: "Webhook handler", type: "task", parent_id: 2 },
      created_at: "2026-12-20T09:10:00.000Z",
    },
    {
      id: 12,
      ticket_id: 4,
      ticket_title: "Webhook handler",
      ticket_type: "task",
      type: "ticket.user_commented",
      actor: "user",
      payload: { comment: "Persist idempotency keys for 24h" },
      created_at: "2026-12-20T09:20:00.000Z",
    },
    {
      id: 13,
      ticket_id: 4,
      ticket_title: "Webhook handler",
      ticket_type: "task",
      type: "ticket.plan_updated",
      actor: "agent",
      payload: { version: 2, version_id: 3, rationale: "Split retry queue", reason_event_ids: [12] },
      created_at: "2026-12-20T09:40:00.000Z",
    },
    {
      id: 14,
      ticket_id: 4,
      ticket_title: "Webhook handler",
      ticket_type: "task",
      type: "ticket.approved",
      actor: "user",
      payload: { approved_revision_id: 3 },
      created_at: "2026-12-20T10:00:00.000Z",
    },
    {
      id: 15,
      ticket_id: 4,
      ticket_title: "Webhook handler",
      ticket_type: "task",
      type: "ticket.plan_changes_requested",
      actor: "user",
      payload: { comment: "Add DLQ fallback on 503" },
      created_at: "2026-12-20T10:30:00.000Z",
    },
    {
      id: 16,
      ticket_id: 4,
      ticket_title: "Webhook handler",
      ticket_type: "task",
      type: "ticket.commit_added",
      actor: "agent",
      payload: { commit_hash: "abc123def456" },
      created_at: "2026-12-20T10:40:00.000Z",
    },
  ],
};

test("classifyEventCategory maps ticket events into branch lifetime categories", () => {
  assert.equal(classifyEventCategory("ticket.plan_updated"), "version");
  assert.equal(classifyEventCategory("ticket.spec_updated"), "version");
  assert.equal(classifyEventCategory("ticket.user_commented"), "feedback");
  assert.equal(classifyEventCategory("ticket.question_answered"), "feedback");
  assert.equal(classifyEventCategory("ticket.plan_changes_requested"), "decision");
  assert.equal(classifyEventCategory("ticket.approved"), "decision");
  assert.equal(classifyEventCategory("ticket.commit_added"), "delivery");
  assert.equal(classifyEventCategory("ticket.created"), "lifecycle");
});

test("buildBranchLifetime orders events chronologically, computes summary, links reasons and feedback status", () => {
  const full = buildBranchLifetime(sample);
  assert.deepEqual(full.summary, {
    ticketCount: 2,
    totalEvents: 7,
    versionCount: 3,
    decisionReasonsCount: 2,
    pendingFeedbackCount: 1,
    approvalCount: 1,
    reworkCount: 1,
    startAt: "2026-12-20T09:00:00.000Z",
    endAt: "2026-12-20T10:40:00.000Z",
  });
  assert.deepEqual(
    full.entries.map((entry) => entry.id),
    [10, 11, 12, 13, 14, 15, 16],
  );

  // Comment #12 was addressed in v2.
  const commentEntry = full.entries.find((entry) => entry.id === 12);
  assert.equal(commentEntry?.addressedInVersion, 2);
  assert.equal(commentEntry?.isPendingFeedback, false);

  // Plan update #13 carries inline versionNumber, decision reasons, payload, and versionSnapshots.
  const planEntry = full.entries.find((entry) => entry.id === 13);
  assert.equal(planEntry?.versionNumber, 2);
  assert.equal(planEntry?.versionReasons.length, 2);
  assert.equal(planEntry?.versionReasons[0].label, "User comment");
  assert.equal(planEntry?.versionReasons[0].tone, "amber");
  assert.equal(planEntry?.payload.rationale, "Split retry queue");
  assert.equal(planEntry?.versionSnapshots.length, 1);
  assert.equal(planEntry?.versionSnapshots[0].kind, "execution_plan");
  assert.match(planEntry?.versionSnapshots[0].content ?? "", /Persist keys for 24h/);

  // Plan changes request #15 is still pending feedback.
  const pendingEntry = full.entries.find((entry) => entry.id === 15);
  assert.equal(pendingEntry?.isPendingFeedback, true);
  assert.equal(pendingEntry?.addressedInVersion, null);

  // Reverse ordering.
  const newestFirst = buildBranchLifetime(sample, { order: "desc" });
  assert.deepEqual(
    newestFirst.entries.map((entry) => entry.id),
    [16, 15, 14, 13, 12, 11, 10],
  );

  // Category filters.
  assert.deepEqual(
    buildBranchLifetime(sample, { filter: "decisions" }).entries.map((entry) => entry.id),
    [12, 13, 14, 15],
  );
  assert.deepEqual(
    buildBranchLifetime(sample, { filter: "versions" }).entries.map((entry) => entry.id),
    [13],
  );
  assert.deepEqual(
    buildBranchLifetime(sample, { filter: "feedback" }).entries.map((entry) => entry.id),
    [12, 15],
  );
  assert.deepEqual(
    buildBranchLifetime(sample, { filter: "delivery" }).entries.map((entry) => entry.id),
    [16],
  );

  // Single-ticket filter preserves branch-wide summary.
  const onlyGroup = buildBranchLifetime(sample, { ticketId: 2 });
  assert.deepEqual(
    onlyGroup.entries.map((entry) => entry.id),
    [10],
  );
  assert.equal(onlyGroup.summary.ticketCount, 2);
});
