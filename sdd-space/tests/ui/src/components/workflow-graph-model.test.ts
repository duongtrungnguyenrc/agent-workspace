import assert from "node:assert/strict";
import test from "node:test";
import * as workflowGraphModel from "../../../../ui/src/components/workflow-graph-model.ts";
import {
  NEXT_HANDLE,
  autoLayout,
  branchHandle,
  connectNodes,
  disconnectEdge,
  endPosition,
  handleBranchIndex,
  moveNode,
  newNode,
  nodePositions,
  nodeTargets,
  tidyWorkflow,
  uniqueKey,
  workflowEdges,
} from "../../../../ui/src/components/workflow-graph-model.ts";

const END = "__end__";

const stage = (key: string, next: string | null = END) =>
  ({
    key,
    title: key,
    type: "stage",
    gate: "none",
    next,
    branches: [],
    skills: [],
    workflow: null,
    instructions: "",
    position: null,
  }) as any;

const branch = (key: string, cases: Array<[string, string]>) =>
  ({
    ...stage(key, null),
    type: "branch",
    branches: cases.map(([label, next]) => ({ label, next })),
  }) as any;

const workflow = (nodes: any[], start = nodes[0]?.key) => ({ name: "task-planning", start, nodes }) as any;

test("an edge is what the document says, and a case with nowhere to go is no edge", () => {
  const flow = workflow([
    stage("read", "plan"),
    branch("plan", [
      ["ready", "build"],
      ["needs work", ""],
    ]),
    stage("build"),
  ]);
  assert.deepEqual(
    workflowEdges(flow).map((edge) => `${edge.sourceHandle} ${edge.source}->${edge.target}`),
    [`${NEXT_HANDLE} read->plan`, `${branchHandle(0)} plan->build`, `${NEXT_HANDLE} build->${END}`],
  );
  // The label is the case, so a reader can tell the two ways out apart.
  assert.equal(workflowEdges(flow)[1].label, "ready");
});

test("a handle says which way out of a node an edge leaves by", () => {
  assert.equal(handleBranchIndex(branchHandle(2)), 2);
  assert.equal(handleBranchIndex(NEXT_HANDLE), null);
  assert.equal(handleBranchIndex(null), null);
});

test("wiring a stage replaces where it went; wiring a branch touches only that case", () => {
  const flow = workflow([
    stage("read", END),
    branch("plan", [
      ["ready", END],
      ["needs work", END],
    ]),
    stage("build"),
  ]);
  const wired = connectNodes(flow, "read", NEXT_HANDLE, "plan", END);
  assert.equal(wired.nodes[0].next, "plan");

  const cased = connectNodes(flow, "plan", branchHandle(1), "read", END);
  assert.deepEqual(
    cased.nodes[1].branches.map((item: any) => item.next),
    [END, "read"],
  );
});

test("a workflow cannot be wired into nonsense", () => {
  const flow = workflow([stage("read"), stage("build")]);
  // To itself, to something the workflow does not have, or from a node that is not there.
  assert.equal(connectNodes(flow, "read", NEXT_HANDLE, "read", END), flow);
  assert.equal(connectNodes(flow, "read", NEXT_HANDLE, "ghost", END), flow);
  assert.equal(connectNodes(flow, "ghost", NEXT_HANDLE, "read", END), flow);
  // The terminal marker is a valid target even though it is not one of the nodes.
  assert.equal(connectNodes(flow, "read", NEXT_HANDLE, END, END).nodes[0].next, END);
  // A branch addressed without a case, or with one it does not have, changes nothing.
  const cased = workflow([branch("plan", [["ready", END]])]);
  assert.equal(connectNodes(cased, "plan", NEXT_HANDLE, END, END), cased);
  assert.equal(connectNodes(cased, "plan", branchHandle(7), END, END), cased);
});

test("cutting an edge leaves the stage with nowhere to go, which is what unfinished looks like", () => {
  const flow = workflow([
    stage("read", "build"),
    branch("plan", [
      ["ready", "build"],
      ["no", "build"],
    ]),
    stage("build"),
  ]);
  assert.equal(disconnectEdge(flow, "read", NEXT_HANDLE).nodes[0].next, null);
  assert.deepEqual(
    disconnectEdge(flow, "plan", branchHandle(0)).nodes[1].branches.map((item: any) => item.next),
    ["", "build"],
  );
  assert.equal(disconnectEdge(flow, "ghost", NEXT_HANDLE), flow);
});

test("dragging a node records where it was put, rounded", () => {
  const flow = workflow([stage("read")]);
  const moved = moveNode(flow, "read", { x: 12.4, y: -7.6 });
  assert.deepEqual(moved.nodes[0].position, { x: 12, y: -8 });
});

test("drag positions stay local and leave workflow edges stable until the drop is saved", () => {
  const updateDragPositions = Reflect.get(workflowGraphModel, "updateDragPositions");
  const workflowEdgeSignature = Reflect.get(workflowGraphModel, "workflowEdgeSignature");
  assert.equal(typeof updateDragPositions, "function");
  assert.equal(typeof workflowEdgeSignature, "function");

  const flow = workflow([
    stage("read", "plan"),
    branch("plan", [
      ["ready", "build"],
      ["needs work", "read"],
    ]),
    stage("build"),
  ]);
  const edgesBefore = Reflect.apply(workflowEdgeSignature, undefined, [flow]);
  const dragPositions = Reflect.apply(updateDragPositions, undefined, [
    {},
    [{ id: "read", position: { x: 240, y: 480 } }],
  ]);

  assert.deepEqual(dragPositions, { read: { x: 240, y: 480 } });
  assert.equal(Reflect.apply(workflowEdgeSignature, undefined, [flow]), edgesBefore);
  const dropped = moveNode(flow, "read", { x: 240, y: 480 });
  assert.equal(Reflect.apply(workflowEdgeSignature, undefined, [dropped]), edgesBefore);
  assert.deepEqual(
    workflowEdges(flow).map((edge) => edge.id),
    ["read:next", "plan:branch:0", "plan:branch:1", "build:next"],
  );
});

test("a node the file has no position for is laid out, and a saved one is left alone", () => {
  const flow = workflow([stage("read", "build"), stage("build")]);
  const laid = nodePositions(flow, END);
  assert.equal(laid.read.y, 0);
  assert.ok(laid.build.y > laid.read.y, "the next stage sits below");

  const placed = workflow([{ ...stage("read"), position: { x: 99, y: 99 } }]);
  assert.deepEqual(nodePositions(placed, END).read, { x: 99, y: 99 });
});

test("tidying discards positions that were dragged by hand", () => {
  const flow = workflow([{ ...stage("read", "build"), position: { x: 900, y: 900 } }, stage("build")]);
  const tidied = tidyWorkflow(flow, END);
  assert.deepEqual(tidied.nodes[0].position, autoLayout(flow, END).read);
  assert.notDeepEqual(tidied.nodes[0].position, { x: 900, y: 900 });
});

test("the end marker sits under whatever leads into it", () => {
  const flow = workflow([
    { ...stage("read", "build"), position: { x: 0, y: 0 } },
    { ...stage("build", END), position: { x: 400, y: 200 } },
  ]);
  const position = endPosition(flow, END);
  // Under `build`, which is the only stage that ends, not midway between the two.
  assert.ok(position.x > 300, `expected it under build, got x=${position.x}`);
  assert.ok(position.y > 200);
});

test("a new node is given a free key and something to lead to", () => {
  const flow = workflow([stage("stage"), stage("stage_2")]);
  const added = newNode(flow, "stage", END, { x: 100, y: 100 });
  assert.equal(added.key, "stage_3");
  assert.equal(added.workflow.nodes.at(-1)!.next, END);

  const decision = newNode(flow, "branch", END, { x: 0, y: 0 });
  assert.equal(decision.key, "decision");
  // A branch leads nowhere by `next`; its cases are what lead on.
  assert.equal(decision.workflow.nodes.at(-1)!.next, null);
  assert.deepEqual(
    decision.workflow.nodes.at(-1)!.branches.map((item: any) => item.label),
    ["Yes", "No"],
  );
});

test("the helpers the rest of the editor leans on still behave", () => {
  assert.deepEqual(nodeTargets(stage("read", "build")), ["build"]);
  assert.deepEqual(
    nodeTargets(
      branch("plan", [
        ["a", "x"],
        ["b", "y"],
      ]),
    ),
    ["x", "y"],
  );
  assert.deepEqual(nodeTargets(stage("read", null)), []);
  assert.equal(uniqueKey("stage", new Set(["stage", "stage_2"])), "stage_3");
  assert.equal(uniqueKey("stage", new Set()), "stage");
});
