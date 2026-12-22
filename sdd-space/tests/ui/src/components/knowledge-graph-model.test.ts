import assert from "node:assert/strict";
import { test } from "node:test";
import type { KnowledgeOverview, SddRef } from "../../../../ui/src/lib/sdd-review.ts";

const pin = (id: string, revision = 1): SddRef => ({ id, revision, contentHash: "a".repeat(64) });
const node = (id: string) => ({ schemaVersion: 0 as const, ref: pin(id), kind: "module" as const, name: id });
const edge = (id: string, subject: string, object: string): KnowledgeOverview["relationships"][number] => ({
  schemaVersion: 0,
  ref: pin(id),
  subject: pin(subject),
  object: pin(object),
  predicate: "relates_to",
  origin: "explicit",
  truthDomain: "intent",
  epistemicStatus: "confirmed",
  lifecycle: "active",
  freshness: "current",
  provenance: [{ snapshot: pin("source"), locator: "spec#graph" }],
  scope: [],
});

test("KG-04 following incoming and parallel edges records exactly the chosen path", async () => {
  const { overviewGraph, focusNode, followEdge, graphKey, rewindTrail } =
    await import("../../../../ui/src/components/knowledge-graph-model.ts");
  const ab = edge("ab", "A", "B");
  const initial = focusNode(
    overviewGraph({
      relationships: [ab, edge("parallel", "A", "B"), edge("bc", "B", "C")],
      nodes: [node("A"), node("B"), node("C")],
    }),
    graphKey(pin("B")),
  );
  const first = followEdge(initial, graphKey(pin("parallel")));
  assert.equal(first.trail.at(-1)?.node, graphKey(pin("A")));
  const second = followEdge(first, graphKey(ab.ref));
  const third = followEdge(second, graphKey(pin("bc")));
  assert.deepEqual(
    third.trail.slice(1).map((step) => step.edge),
    ["parallel", "ab", "bc"].map((id) => graphKey(pin(id))),
  );
  assert.deepEqual(rewindTrail(third, 1).trail, first.trail);
});

test("overview excludes relationships pinned to revisions outside the graph", async () => {
  const { overviewGraph } = await import("../../../../ui/src/components/knowledge-graph-model.ts");
  const graph = overviewGraph({
    nodes: [{ ...node("A"), ref: pin("A", 2) }, node("B")],
    relationships: [edge("ab", "A", "B")],
  });
  assert.equal(graph.edges.size, 0);
});

test("project graph includes disconnected nodes and narrows to matching knowledge without moving retained nodes", async () => {
  const { overviewGraph, narrowGraph, focusNode, graphKey } =
    await import("../../../../ui/src/components/knowledge-graph-model.ts");
  const full = overviewGraph({
    nodes: [node("Cart"), node("Payment"), node("Payment adapter"), node("Audit")],
    relationships: [edge("cart", "Cart", "Payment"), edge("payments", "Payment", "Payment adapter")],
  });
  const scope = narrowGraph(full, new Set(["Payment", "Payment adapter"]));
  assert.equal(full.nodes.size, 4);
  assert.deepEqual(
    [...scope.nodes.values()].map(({ name }) => name),
    ["Payment", "Payment adapter"],
  );
  assert.deepEqual(
    [...scope.edges.values()].map(({ ref }) => ref?.id),
    ["payments"],
  );
  assert.equal(scope.nodes.get(graphKey(pin("Payment")))?.position, full.nodes.get(graphKey(pin("Payment")))?.position);
  assert.deepEqual(focusNode(full, graphKey(pin("Audit"))).trail, [{ node: graphKey(pin("Audit")) }]);
  assert.equal(narrowGraph(full, new Set()).nodes.size, 0);
  assert.equal(narrowGraph(full, new Set(["Payment"]), true).nodes.size, 3);
});

test("isolating a node keeps both incoming and outgoing branches within the selected hop depth", async () => {
  const { overviewGraph, isolateBranch, activeNode, graphKey } =
    await import("../../../../ui/src/components/knowledge-graph-model.ts");
  const graph = overviewGraph({
    nodes: [node("A"), node("B"), node("C"), node("D"), node("E")],
    relationships: [edge("ab", "A", "B"), edge("bc", "B", "C"), edge("cd", "C", "D")],
  });
  const selected = graphKey(pin("B"));
  const branch = isolateBranch(graph, selected, 1);
  assert.deepEqual(
    [...branch.nodes.values()].map(({ name }) => name),
    ["A", "B", "C"],
  );
  assert.equal(branch.edges.size, 2);
  assert.equal(activeNode(branch), selected);
  assert.equal(branch.nodes.get(selected)?.position, graph.nodes.get(selected)?.position);
  assert.equal(isolateBranch(graph, selected, 2).nodes.size, 4);
  assert.equal(isolateBranch(graph, selected, Infinity).nodes.size, 4);
  assert.equal(graph.nodes.size, 5);
});

test("related work items are connected through actual graph edges, nearest first", async () => {
  const { overviewGraph, relatedWorkItems, graphKey } =
    await import("../../../../ui/src/components/knowledge-graph-model.ts");
  const work = (id: string) => ({ ...node(id), kind: "work_item" as const });
  const graph = overviewGraph({
    nodes: [node("module"), node("requirement"), work("near"), work("far"), work("unrelated")],
    relationships: [
      edge("near", "near", "module"),
      edge("req", "module", "requirement"),
      edge("far", "far", "requirement"),
    ],
  });
  assert.deepEqual(
    relatedWorkItems(graph, graphKey(pin("module"))).map(({ node, distance }) => [node.name, distance]),
    [
      ["near", 1],
      ["far", 2],
    ],
  );
});

test("Board tickets appear in the graph using only their recorded parent links and open their ticket records", async () => {
  const { overviewGraph, narrowGraph, relatedWorkItems, graphKey, matchingTicketKeys } =
    await import("../../../../ui/src/components/knowledge-graph-model.ts");
  const tickets = [
    { id: 7, parent_id: null, title: "Checkout" },
    { id: 8, parent_id: 7, title: "Add payment form" },
    { id: 9, parent_id: 42, title: "Standalone tasks" },
  ];
  const graph = overviewGraph({ nodes: [node("requirement")], relationships: [] }, tickets);
  assert.equal(graph.nodes.size, 4);
  const checkout = graph.nodes.get("board-ticket/7");
  assert.equal(checkout?.name, "Checkout");
  assert.equal(checkout?.ticketId, 7);
  assert.equal(graph.nodes.get(graphKey(pin("requirement")))?.name, "requirement");
  assert.deepEqual(
    [...graph.edges.values()].map(({ subject, object, predicate }) => [subject, object, predicate]),
    [["board-ticket/8", "board-ticket/7", "child_of"]],
  );
  assert.deepEqual(relatedWorkItems(graph, "board-ticket/7"), []);
  const scope = narrowGraph(graph, matchingTicketKeys(tickets, "SDD-8"));
  assert.deepEqual([...scope.nodes.keys()], ["board-ticket/8"]);
  assert.deepEqual([...matchingTicketKeys(tickets, " PAYMENT FORM ")], ["board-ticket/8"]);
});

test("PV-8: board ticket nodes expose revision versions, pending feedback, and match revision reason searches", async () => {
  const { overviewGraph, matchingTicketKeys } =
    await import("../../../../ui/src/components/knowledge-graph-model.ts");
  const tickets = [
    {
      id: 12,
      parent_id: null,
      title: "Billing webhook",
      plan_version: 3,
      pending_feedback_count: 2,
      latest_revision_reason: "Switch to idempotency key header",
      latest_pending_feedback: "Retry 502 responses with backoff",
    },
    { id: 13, parent_id: null, title: "Plain ticket" },
  ];
  const graph = overviewGraph({ nodes: [], relationships: [] }, tickets);
  const revised = graph.nodes.get("board-ticket/12");
  assert.equal(revised?.kind, "board_ticket");
  assert.equal(revised.planVersion, 3);
  assert.equal(revised.pendingFeedbackCount, 2);
  assert.equal(revised.latestRevisionReason, "Switch to idempotency key header");
  assert.equal(revised.latestPendingFeedback, "Retry 502 responses with backoff");
  const plain = graph.nodes.get("board-ticket/13");
  assert.equal(plain?.kind, "board_ticket");
  assert.equal(plain.planVersion, undefined);
  assert.equal(plain.pendingFeedbackCount, undefined);
  assert.deepEqual([...matchingTicketKeys(tickets, "idempotency key")], ["board-ticket/12"]);
  assert.deepEqual([...matchingTicketKeys(tickets, "502 responses")], ["board-ticket/12"]);
});

test("prioritizeGraphNodes and sliceGraphNodes stream focused, neighbor, and highlighted nodes without moving positions", async () => {
  const { overviewGraph, focusNode, prioritizeGraphNodes, sliceGraphNodes } =
    await import("../../../../ui/src/components/knowledge-graph-model.ts");
  const tickets = [
    { id: 1, parent_id: null, title: "Plain root" },
    { id: 2, parent_id: 1, title: "Plain sibling" },
    { id: 3, parent_id: 1, title: "Revised node", plan_version: 2 },
    { id: 4, parent_id: null, title: "Pending node", pending_feedback_count: 1 },
  ];
  const full = focusNode(overviewGraph({ nodes: [], relationships: [] }, tickets), "board-ticket/2");
  const order = prioritizeGraphNodes(full);
  // Focused node first, then its neighbor (board-ticket/1), then highlighted nodes (pending/revised).
  assert.equal(order[0], "board-ticket/2");
  assert.equal(order[1], "board-ticket/1");
  assert.equal(order[2], "board-ticket/4");
  assert.equal(order[3], "board-ticket/3");

  const sliced = sliceGraphNodes(full, new Set(["board-ticket/2", "board-ticket/1"]));
  assert.equal(sliced.nodes.size, 2);
  assert.equal(sliced.edges.size, 1);
  assert.equal(sliced.nodes.get("board-ticket/2")?.position, full.nodes.get("board-ticket/2")?.position);
  assert.deepEqual(sliced.trail, [{ node: "board-ticket/2" }]);
});
