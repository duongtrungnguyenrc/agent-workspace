import assert from "node:assert/strict";
import { test } from "node:test";
import { overviewGraph } from "../../../../ui/src/components/knowledge-graph-model.ts";
import type { BranchLifetimeEntry } from "../../../../ui/src/lib/branch-history.ts";
import { diffSnapshotLines, projectBranchAtStep } from "../../../../ui/src/lib/branch-playback.ts";

const entries: BranchLifetimeEntry[] = [
  {
    id: 1,
    ticketId: 2,
    ticketTitle: "Checkout reliability",
    ticketType: "group",
    type: "ticket.created",
    label: "Ticket created",
    tone: "emerald",
    category: "lifecycle",
    actor: "user",
    createdAt: "2026-12-20T09:00:00.000Z",
    summary: "",
    payload: {},
    versionNumber: null,
    versionReasons: [],
    versionSnapshots: [],
    addressedInVersion: null,
    isPendingFeedback: false,
  },
  {
    id: 2,
    ticketId: 4,
    ticketTitle: "Webhook handler",
    ticketType: "task",
    type: "ticket.created",
    label: "Ticket created",
    tone: "emerald",
    category: "lifecycle",
    actor: "agent",
    createdAt: "2026-12-20T09:10:00.000Z",
    summary: "",
    payload: {},
    versionNumber: null,
    versionReasons: [],
    versionSnapshots: [],
    addressedInVersion: null,
    isPendingFeedback: false,
  },
  {
    id: 3,
    ticketId: 4,
    ticketTitle: "Webhook handler",
    ticketType: "task",
    type: "ticket.plan_updated",
    label: "Execution plan updated",
    tone: "violet",
    category: "version",
    actor: "agent",
    createdAt: "2026-12-20T09:11:00.000Z",
    summary: "Version v1",
    payload: { version: 1 },
    versionNumber: 1,
    versionReasons: [],
    versionSnapshots: [
      {
        id: 10,
        kind: "execution_plan",
        content: "- [ ] Parse webhook payload\n- [ ] Persist payment status",
        createdAt: "2026-12-20T09:11:00.000Z",
      },
    ],
    addressedInVersion: null,
    isPendingFeedback: false,
  },
  {
    id: 4,
    ticketId: 4,
    ticketTitle: "Webhook handler",
    ticketType: "task",
    type: "ticket.plan_changes_requested",
    label: "Plan changes requested",
    tone: "orange",
    category: "decision",
    actor: "user",
    createdAt: "2026-12-20T09:20:00.000Z",
    summary: "Use Idempotency-Key header",
    payload: { comment: "Use Idempotency-Key header" },
    versionNumber: null,
    versionReasons: [],
    versionSnapshots: [],
    addressedInVersion: 2,
    isPendingFeedback: false,
  },
  {
    id: 5,
    ticketId: 4,
    ticketTitle: "Webhook handler",
    ticketType: "task",
    type: "ticket.plan_updated",
    label: "Execution plan updated",
    tone: "violet",
    category: "version",
    actor: "agent",
    createdAt: "2026-12-20T09:30:00.000Z",
    summary: "Version v2",
    payload: { version: 2, reason_event_ids: [4] },
    versionNumber: 2,
    versionReasons: [
      {
        label: "Plan changes requested",
        tone: "orange",
        actor: "user",
        text: "Use Idempotency-Key header",
      },
    ],
    versionSnapshots: [
      {
        id: 11,
        kind: "execution_plan",
        content: "- [ ] Parse webhook payload\n- [ ] Check Idempotency-Key header\n- [ ] Persist payment status",
        createdAt: "2026-12-20T09:30:00.000Z",
      },
    ],
    addressedInVersion: null,
    isPendingFeedback: false,
  },
];

test("diffSnapshotLines computes added and removed lines with cap", () => {
  const initial = diffSnapshotLines(null, "- [ ] A\n- [ ] B\n\n- [ ] C", 2);
  assert.deepEqual(initial, { added: ["- [ ] A", "- [ ] B"], removed: [] });

  const changed = diffSnapshotLines(
    "- [ ] A\n- [ ] Old step\n- [ ] C",
    "- [ ] A\n- [ ] New step\n- [ ] Extra step\n- [ ] C",
  );
  assert.deepEqual(changed, {
    added: ["- [ ] New step", "- [ ] Extra step"],
    removed: ["- [ ] Old step"],
  });
});

test("projectBranchAtStep materializes nodes, updates rings, computes diffs, and connects causal trail", () => {
  const base = overviewGraph(
    { nodes: [], relationships: [] },
    [
      { id: 2, parent_id: null, title: "Checkout reliability", plan_version: 1 },
      { id: 4, parent_id: 2, title: "Webhook handler", plan_version: 2, latest_revision_reason: "Use Idempotency-Key header" },
    ],
  );
  const originalChildPos = base.nodes.get("board-ticket/4")?.position;

  // Step 0: only SDD-2 exists.
  const step0 = projectBranchAtStep(base, entries, 0);
  assert.deepEqual([...step0.graph.nodes.keys()], ["board-ticket/2"]);
  assert.equal(step0.createdNow, true);
  assert.equal(step0.graph.edges.size, 0);

  // Step 1: SDD-4 appears and links causally from SDD-2 along child_of edge.
  const step1 = projectBranchAtStep(base, entries, 1);
  assert.equal(step1.graph.nodes.size, 2);
  assert.equal(step1.graph.edges.size, 1);
  assert.equal(step1.createdNow, true);
  assert.deepEqual(step1.graph.nodes.get("board-ticket/4")?.position, originalChildPos);
  assert.equal(step1.graph.trail.at(-1)?.node, "board-ticket/4");
  assert.equal(step1.graph.trail.at(-1)?.edge, "board-parent/4");

  // Step 3: plan_changes_requested lights up SDD-4 as pending feedback (orange ring).
  const step3 = projectBranchAtStep(base, entries, 3);
  const pendingChild = step3.graph.nodes.get("board-ticket/4");
  assert.equal(pendingChild?.kind, "board_ticket");
  assert.equal(pendingChild.pendingFeedbackCount, 1);
  assert.equal(pendingChild.latestPendingFeedback, "Use Idempotency-Key header");

  // Step 4: v2 consumes pending feedback, sets planVersion=2, attaches reason, and computes line diff vs v1.
  const step4 = projectBranchAtStep(base, entries, 4);
  const revisedChild = step4.graph.nodes.get("board-ticket/4");
  assert.equal(revisedChild?.kind, "board_ticket");
  assert.equal(revisedChild.planVersion, 2);
  assert.equal(revisedChild.pendingFeedbackCount, undefined);
  assert.equal(revisedChild.latestRevisionReason, "Use Idempotency-Key header");
  assert.deepEqual(step4.diff, {
    added: ["- [ ] Check Idempotency-Key header"],
    removed: [],
  });
});
