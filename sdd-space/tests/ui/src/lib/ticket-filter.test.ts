import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTicketSearchIndex, filterTickets } from "../../../../ui/src/lib/ticket-filter.ts";
import type { TicketListItem } from "../../../../ui/src/types/kanban.ts";

function makeTicket(overrides: Partial<TicketListItem> & { id: number; title: string }): TicketListItem {
  return {
    parent_id: null,
    type: "task",
    kind: "feature",
    status: "open",
    user_reviewed: false,
    progress_percent: null,
    raw_requirement: "",
    specification: "",
    execution_plan: "",
    source_type: null,
    source_id: null,
    source_url: null,
    source_snapshot: "",
    source_evidence: [],
    user_comments: "",
    open_questions: "",
    local_review: "pending",
    local_review_note: "",
    branch: null,
    base_commit: null,
    head_commit: null,
    pr_url: null,
    pr_number: null,
    pr_status: null,
    pipeline_status: null,
    pipeline_url: null,
    action_items: "",
    created_at: "2026-12-20T00:00:00.000Z",
    updated_at: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

const sampleTickets: TicketListItem[] = [
  makeTicket({
    id: 1,
    title: "Payment webhook handler",
    type: "task",
    kind: "feature",
    status: "in_progress",
    user_reviewed: true,
    execution_plan: "Verify Idempotency-Key header",
  }),
  makeTicket({
    id: 2,
    title: "Fix retry banner overflow",
    type: "task",
    kind: "bugfix",
    status: "hold",
    user_reviewed: false,
    branch: "fix/retry-banner",
  }),
  makeTicket({
    id: 3,
    title: "Checkout reliability",
    type: "group",
    kind: null,
    status: "open",
    user_reviewed: false,
  }),
];

test("buildTicketSearchIndex and filterTickets match ticket IDs, fields, and set-based facets", () => {
  const index = buildTicketSearchIndex(sampleTickets);

  assert.equal(
    filterTickets(sampleTickets, index, { query: "", types: [], kinds: [], statuses: [], reviews: [] }).length,
    3,
  );

  // Matches ticket ID and body fields case-insensitively.
  assert.deepEqual(
    filterTickets(sampleTickets, index, { query: "SDD-1", types: [], kinds: [], statuses: [], reviews: [] }).map(
      (t) => t.id,
    ),
    [1],
  );
  assert.deepEqual(
    filterTickets(sampleTickets, index, {
      query: "idempotency-key",
      types: [],
      kinds: [],
      statuses: [],
      reviews: [],
    }).map((t) => t.id),
    [1],
  );

  // Facet filters.
  assert.deepEqual(
    filterTickets(sampleTickets, index, { query: "", types: ["group"], kinds: [], statuses: [], reviews: [] }).map(
      (t) => t.id,
    ),
    [3],
  );
  assert.deepEqual(
    filterTickets(sampleTickets, index, { query: "", types: [], kinds: ["bugfix"], statuses: [], reviews: [] }).map(
      (t) => t.id,
    ),
    [2],
  );
  assert.deepEqual(
    filterTickets(sampleTickets, index, {
      query: "",
      types: [],
      kinds: [],
      statuses: ["in_progress", "hold"],
      reviews: ["approved"],
    }).map((t) => t.id),
    [1],
  );
});
