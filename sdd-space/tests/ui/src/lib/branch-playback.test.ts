import assert from "node:assert/strict";
import { test } from "node:test";
import { overviewGraph } from "../../../../ui/src/components/knowledge-graph-model.ts";
import type { BranchLifetimeEntry } from "../../../../ui/src/lib/branch-history.ts";
import {
  buildEntityLifecycleSteps,
  diffSnapshotLines,
  pickDefaultPlaybackRoot,
  projectBranchAtStep,
  projectEntityBranchAtStep,
} from "../../../../ui/src/lib/branch-playback.ts";
import type { BranchHistoryTicket } from "../../../../ui/src/types/kanban.ts";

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
  const base = overviewGraph({ nodes: [], relationships: [] }, [
    { id: 2, parent_id: null, title: "Checkout reliability", plan_version: 1 },
    {
      id: 4,
      parent_id: 2,
      title: "Webhook handler",
      plan_version: 2,
      latest_revision_reason: "Use Idempotency-Key header",
    },
  ]);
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
  assert.equal(step4.parentKey, "board-ticket/2");
});

test("projectBranchAtStep seeds v1 baseline from tickets and diffs spec_updated and plan_updated by matching kind", () => {
  const base = overviewGraph({ nodes: [], relationships: [] }, [
    { id: 2, parent_id: null, title: "Checkout reliability", plan_version: 1 },
    { id: 4, parent_id: 2, title: "Webhook handler", plan_version: 2 },
  ]);
  const tickets: BranchHistoryTicket[] = [
    {
      id: 4,
      parent_id: 2,
      title: "Webhook handler",
      type: "task",
      kind: "feature",
      status: "open",
      user_reviewed: false,
      plan_version: 2,
      pending_feedback_count: 0,
      created_at: "2026-12-20T09:10:00.000Z",
      updated_at: "2026-12-20T09:30:00.000Z",
      plan_history: [
        {
          id: 1,
          version: 1,
          actor: "agent",
          created_at: "2026-12-20T09:10:00.000Z",
          kinds: ["specification", "execution_plan"],
          revision_ids: [101, 102],
          approved: false,
          rationale: null,
          reasons: [],
          legacy_untracked: false,
        },
        {
          id: 2,
          version: 2,
          actor: "agent",
          created_at: "2026-12-20T09:30:00.000Z",
          kinds: ["specification", "execution_plan"],
          revision_ids: [201, 202],
          approved: false,
          rationale: "Add idempotency",
          reasons: [],
          legacy_untracked: false,
        },
      ],
      pending_feedback: [],
      revisions: [
        {
          id: 101,
          ticket_id: 4,
          version_id: 1,
          kind: "specification",
          content: "Spec v1\nVerify signature",
          created_at: "2026-12-20T09:10:00.000Z",
        },
        {
          id: 102,
          ticket_id: 4,
          version_id: 1,
          kind: "execution_plan",
          content: "- [ ] Step 1\n- [ ] Old step",
          created_at: "2026-12-20T09:10:00.000Z",
        },
        {
          id: 201,
          ticket_id: 4,
          version_id: 2,
          kind: "specification",
          content: "Spec v1\nVerify signature\nReject duplicate keys",
          created_at: "2026-12-20T09:30:00.000Z",
        },
        {
          id: 202,
          ticket_id: 4,
          version_id: 2,
          kind: "execution_plan",
          content: "- [ ] Step 1\n- [ ] Check Idempotency-Key",
          created_at: "2026-12-20T09:30:00.000Z",
        },
      ],
    },
  ];
  const versionedEntries: BranchLifetimeEntry[] = [
    {
      id: 10,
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
      id: 11,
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
      id: 12,
      ticketId: 4,
      ticketTitle: "Webhook handler",
      ticketType: "task",
      type: "ticket.spec_updated",
      label: "Specification updated",
      tone: "violet",
      category: "version",
      actor: "agent",
      createdAt: "2026-12-20T09:30:00.000Z",
      summary: "Version v2",
      payload: { version: 2 },
      versionNumber: 2,
      versionReasons: [],
      versionSnapshots: [
        {
          id: 201,
          kind: "specification",
          content: "Spec v1\nVerify signature\nReject duplicate keys",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
        {
          id: 202,
          kind: "execution_plan",
          content: "- [ ] Step 1\n- [ ] Check Idempotency-Key",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
      ],
      addressedInVersion: null,
      isPendingFeedback: false,
    },
    {
      id: 13,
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
      payload: { version: 2 },
      versionNumber: 2,
      versionReasons: [],
      versionSnapshots: [
        {
          id: 201,
          kind: "specification",
          content: "Spec v1\nVerify signature\nReject duplicate keys",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
        {
          id: 202,
          kind: "execution_plan",
          content: "- [ ] Step 1\n- [ ] Check Idempotency-Key",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
      ],
      addressedInVersion: null,
      isPendingFeedback: false,
    },
  ];

  // ticket.created seeds v1 baseline and previews initial execution_plan.
  const createdFrame = projectBranchAtStep(base, versionedEntries, 1, tickets);
  assert.equal(createdFrame.parentKey, "board-ticket/2");
  assert.equal(createdFrame.diffKind, "execution_plan");
  assert.deepEqual(createdFrame.diff, {
    added: ["- [ ] Step 1", "- [ ] Old step"],
    removed: [],
  });
  const createdNode = createdFrame.graph.nodes.get("board-ticket/4");
  assert.equal(createdNode?.kind, "board_ticket");
  assert.equal(createdNode.planVersion, 1);

  // spec_updated diffs specification against v1 without touching execution_plan baseline.
  const specFrame = projectBranchAtStep(base, versionedEntries, 2, tickets);
  assert.equal(specFrame.diffKind, "specification");
  assert.deepEqual(specFrame.diff, {
    added: ["Reject duplicate keys"],
    removed: [],
  });

  // Subsequent plan_updated diffs execution_plan against v1 (not against v2 written by spec_updated).
  const planFrame = projectBranchAtStep(base, versionedEntries, 3, tickets);
  assert.equal(planFrame.diffKind, "execution_plan");
  assert.deepEqual(planFrame.diff, {
    added: ["- [ ] Check Idempotency-Key"],
    removed: ["- [ ] Old step"],
  });
});

test("pickDefaultPlaybackRoot prefers the active board ticket or the root of the largest connected ticket branch", () => {
  const graph = overviewGraph({ nodes: [], relationships: [] }, [
    { id: 1, parent_id: null, title: "Standalone ticket", plan_version: 1 },
    { id: 2, parent_id: null, title: "Group root", plan_version: 1 },
    { id: 3, parent_id: 2, title: "Feature child", plan_version: 1 },
    { id: 4, parent_id: 3, title: "Task grandchild", plan_version: 3, pending_feedback_count: 1 },
  ]);
  // Without an active ticket, selects root of largest connected branch (SDD-2), not lonely SDD-1.
  assert.equal(pickDefaultPlaybackRoot(graph), "board-ticket/2");
  // When an active board ticket is already selected, prefers it.
  assert.equal(pickDefaultPlaybackRoot(graph, "board-ticket/1"), "board-ticket/1");
  // Non-ticket active node falls back to the largest connected ticket branch root.
  assert.equal(pickDefaultPlaybackRoot(graph, "entity/nonexistent"), "board-ticket/2");
});

test("buildEntityLifecycleSteps and projectEntityBranchAtStep order by BFS and lifecycle stage", () => {
  const hash = "a".repeat(64);
  const ref = (id: string) => ({ id, revision: 1, contentHash: hash });
  const entityGraph = overviewGraph({
    nodes: [
      { schemaVersion: 0, ref: ref("req-1"), kind: "requirement", name: "Checkout requirement" },
      { schemaVersion: 0, ref: ref("dec-1"), kind: "decision", name: "Server pricing" },
      { schemaVersion: 0, ref: ref("mod-1"), kind: "module", name: "Pricing module" },
      { schemaVersion: 0, ref: ref("ev-1"), kind: "evidence", name: "Pricing tests" },
    ],
    relationships: [
      {
        schemaVersion: 0,
        ref: ref("rel-mod"),
        subject: ref("mod-1"),
        object: ref("req-1"),
        predicate: "implements",
        truthDomain: "implementation",
        epistemicStatus: "confirmed",
        lifecycle: "active",
        freshness: "current",
        origin: "explicit",
        scope: [],
        provenance: [],
      },
      {
        schemaVersion: 0,
        ref: ref("rel-dec"),
        subject: ref("req-1"),
        object: ref("dec-1"),
        predicate: "constrained_by",
        truthDomain: "intent",
        epistemicStatus: "confirmed",
        lifecycle: "active",
        freshness: "current",
        origin: "explicit",
        scope: [],
        provenance: [],
      },
      {
        schemaVersion: 0,
        ref: ref("rel-ev"),
        subject: ref("ev-1"),
        object: ref("mod-1"),
        predicate: "relates_to",
        truthDomain: "verification",
        epistemicStatus: "inferred",
        lifecycle: "active",
        freshness: "current",
        origin: "ai_inferred",
        scope: [],
        provenance: [],
      },
    ],
  });
  const rootKey = `${ref("req-1").id}:1:${hash}`;
  const decKey = `${ref("dec-1").id}:1:${hash}`;
  const modKey = `${ref("mod-1").id}:1:${hash}`;
  const evKey = `${ref("ev-1").id}:1:${hash}`;

  const steps = buildEntityLifecycleSteps(entityGraph, rootKey);
  assert.deepEqual(
    steps.map((s) => s.nodeKey),
    [rootKey, decKey, modKey, evKey],
  );
  assert.equal(steps[1].parentKey, rootKey);
  assert.equal(steps[1].tone, "violet");
  assert.equal(steps[2].parentKey, rootKey);
  assert.equal(steps[2].predicate, "implements");
  assert.equal(steps[3].parentKey, modKey);
  assert.equal(steps[3].tone, "orange");

  const f0 = projectEntityBranchAtStep(entityGraph, steps, 0);
  assert.equal(f0.visibleNodeCount, 1);
  assert.equal(f0.graph.edges.size, 0);

  const f2 = projectEntityBranchAtStep(entityGraph, steps, 2);
  assert.equal(f2.visibleNodeCount, 3);
  assert.equal(f2.graph.edges.size, 2);
  assert.equal(f2.parentKey, rootKey);
  assert.equal(f2.graph.trail.at(-1)?.node, modKey);
});
