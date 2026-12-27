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

test("closed tickets do not appear in the pending review filter", () => {
  const tickets = [...sampleTickets, makeTicket({ id: 4, title: "Closed without approval", status: "closed" })];
  const index = buildTicketSearchIndex(tickets);
  assert.deepEqual(
    filterTickets(tickets, index, { query: "", types: [], kinds: [], statuses: [], reviews: ["pending"] }).map(
      ({ id }) => id,
    ),
    [2, 3],
  );
});

test("numeric and prefixed searches select exact ticket IDs; text finds all normalized terms", () => {
  const tickets = [
    makeTicket({ id: 10, title: "Điều chỉnh phiếu thu", raw_requirement: "Đồng bộ hóa đơn" }),
    makeTicket({ id: 100, title: "Validate external reference", execution_plan: "Review SDD-10" }),
    makeTicket({ id: 110, title: "Payment gateway v10" }),
  ];
  const index = buildTicketSearchIndex(tickets);
  const search = (query: string, statuses: TicketListItem["status"][] = []) =>
    filterTickets(tickets, index, { query, types: [], kinds: [], statuses, reviews: [] }).map(({ id }) => id);
  assert.deepEqual(search("10"), [10]);
  assert.deepEqual(search(" SDD-10 "), [10]);
  assert.deepEqual(search("1"), []);
  assert.deepEqual(search("SDD-10", ["closed"]), []);
  assert.deepEqual(search("PHIEU  dieu chinh"), [10]);
  assert.deepEqual(search("hoa don dieu"), [10]);
  assert.deepEqual(search("phieu webhook"), []);
});
