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
    [...scope.edges.values()].map(({ ref }) => ref.id),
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
