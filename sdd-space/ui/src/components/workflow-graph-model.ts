import type { StageGate, WorkflowInput, WorkflowNodeInput } from "../types/workspace";

/**
 * What the workflow editor draws, and what dragging or wiring in it means back in the document.
 *
 * The graph is a view of the workflow file: a stage's `next`, or a branch's `branches[i].next`, is the edge, and a
 * node's saved position is where it sits. Keeping the translation here rather than in the canvas means the rules for
 * connecting, disconnecting and laying out are the same whichever library is drawing them, and can be read on their
 * own.
 */

export const NODE_W = 250;
export const NODE_H = 118;
export const COL_GAP = 300;
export const ROW_GAP = 186;

export const gateTone: Record<StageGate, string> = {
  none: "neutral",
  approval: "emerald",
  local_review: "orange",
  ask_user: "amber",
};

export const gateLabel: Record<StageGate, string> = {
  none: "No gate",
  approval: "Plan approval",
  local_review: "Local review",
  ask_user: "Ask the user",
};

export function nodeTargets(node: WorkflowNodeInput): string[] {
  return node.type === "branch" ? node.branches.map((branch) => branch.next) : node.next ? [node.next] : [];
}

export function uniqueKey(prefix: string, taken: Set<string>) {
  if (!taken.has(prefix)) return prefix;
  let index = 2;
  while (taken.has(`${prefix}_${index}`)) index += 1;
  return `${prefix}_${index}`;
}

/** Which way out of a node an edge leaves by: a branch has one per case, everything else has `next`. */
export const NEXT_HANDLE = "next";
export const branchHandle = (index: number) => `branch:${index}`;

export function handleBranchIndex(handle: string | null | undefined) {
  const match = /^branch:(\d+)$/.exec(String(handle || ""));
  return match ? Number(match[1]) : null;
}

/** Layered top-to-bottom layout used for nodes the file has no saved position for. */
export function autoLayout(workflow: WorkflowInput, endKey: string) {
  const byKey = new Map(workflow.nodes.map((node) => [node.key, node]));
  const depth = new Map<string, number>();
  const queue: Array<[string, number]> = byKey.has(workflow.start) ? [[workflow.start, 0]] : [];
  while (queue.length) {
    const [key, level] = queue.shift()!;
    if (depth.has(key)) continue;
    depth.set(key, level);
    for (const target of nodeTargets(byKey.get(key)!)) {
      if (target !== endKey && byKey.has(target) && !depth.has(target)) queue.push([target, level + 1]);
    }
  }
  const orphanLevel = Math.max(-1, ...[...depth.values()]) + 1;
  for (const node of workflow.nodes) if (!depth.has(node.key)) depth.set(node.key, orphanLevel);
  const columns = new Map<number, string[]>();
  for (const node of workflow.nodes) {
    const level = depth.get(node.key) ?? 0;
    columns.set(level, [...(columns.get(level) || []), node.key]);
  }
  const positions: Record<string, { x: number; y: number }> = {};
  for (const [level, keys] of columns) {
    keys.forEach((key, index) => {
      positions[key] = {
        x: index * COL_GAP - ((keys.length - 1) * COL_GAP) / 2,
        y: level * ROW_GAP,
      };
    });
  }
  return positions;
}

export function nodePositions(workflow: WorkflowInput, endKey: string) {
  const auto = autoLayout(workflow, endKey);
  const result: Record<string, { x: number; y: number }> = {};
  for (const node of workflow.nodes) result[node.key] = node.position || auto[node.key] || { x: 0, y: 0 };
  return result;
}

/** Where the terminal marker sits: under whatever leads into it, or under everything when nothing does. */
export function endPosition(workflow: WorkflowInput, endKey: string) {
  const positions = nodePositions(workflow, endKey);
  const values = Object.values(positions);
  if (!values.length) return { x: 0, y: ROW_GAP };
  const leadingIn = workflow.nodes
    .filter((node) => nodeTargets(node).includes(endKey))
    .map((node) => positions[node.key]);
  const anchor = leadingIn.length ? leadingIn : values;
  return {
    x: Math.round(anchor.reduce((sum, position) => sum + position.x, 0) / anchor.length) + NODE_W / 2 - 48,
    y: Math.max(...values.map((position) => position.y)) + ROW_GAP,
  };
}

export type FlowEdge = {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  label: string;
};

/** Every edge the document describes. A branch case with no target yet simply has no edge. */
export function workflowEdges(workflow: WorkflowInput): FlowEdge[] {
  return workflow.nodes.flatMap((node) =>
    node.type === "branch"
      ? node.branches.flatMap((branch, index) =>
          branch.next
            ? [
                {
                  id: `${node.key}:${branchHandle(index)}`,
                  source: node.key,
                  sourceHandle: branchHandle(index),
                  target: branch.next,
                  label: branch.label,
                },
              ]
            : [],
        )
      : node.next
        ? [
            {
              id: `${node.key}:${NEXT_HANDLE}`,
              source: node.key,
              sourceHandle: NEXT_HANDLE,
              target: node.next,
              label: "",
            },
          ]
        : [],
  );
}

function patch(workflow: WorkflowInput, key: string, change: Partial<WorkflowNodeInput>): WorkflowInput {
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => (node.key === key ? { ...node, ...change } : node)),
  };
}

/**
 * Wiring one node to another. A stage has a single way out, so connecting it again replaces where it went; a branch
 * case is addressed by its own handle. A node cannot lead to itself, and neither end may be something the workflow
 * does not have.
 */
export function connectNodes(
  workflow: WorkflowInput,
  from: string,
  handle: string | null | undefined,
  to: string,
  endKey: string,
): WorkflowInput {
  const node = workflow.nodes.find((item) => item.key === from);
  if (!node || !to || to === from) return workflow;
  if (to !== endKey && !workflow.nodes.some((item) => item.key === to)) return workflow;
  const branch = handleBranchIndex(handle);
  if (node.type === "branch") {
    if (branch === null || !node.branches[branch]) return workflow;
    return patch(workflow, from, {
      branches: node.branches.map((item, index) => (index === branch ? { ...item, next: to } : item)),
    });
  }
  return patch(workflow, from, { next: to });
}

/** Cutting an edge leaves the stage with nowhere to go, which is what an unfinished workflow looks like. */
export function disconnectEdge(
  workflow: WorkflowInput,
  from: string,
  handle: string | null | undefined,
): WorkflowInput {
  const node = workflow.nodes.find((item) => item.key === from);
  if (!node) return workflow;
  const branch = handleBranchIndex(handle);
  if (node.type === "branch") {
    if (branch === null || !node.branches[branch]) return workflow;
    return patch(workflow, from, {
      branches: node.branches.map((item, index) => (index === branch ? { ...item, next: "" } : item)),
    });
  }
  return patch(workflow, from, { next: null });
}

export function moveNode(workflow: WorkflowInput, key: string, position: { x: number; y: number }): WorkflowInput {
  return patch(workflow, key, {
    position: { x: Math.round(position.x), y: Math.round(position.y) },
  });
}

export function updateDragPositions(
  positions: Record<string, { x: number; y: number }>,
  changes: Array<{ id: string; position: { x: number; y: number } }>,
): Record<string, { x: number; y: number }> {
  return changes.reduce((next, change) => ({ ...next, [change.id]: change.position }), positions);
}

export function workflowEdgeSignature(workflow: WorkflowInput): string {
  return JSON.stringify(workflowEdges(workflow));
}

/** Lays every node out again, discarding positions that were dragged by hand. */
export function tidyWorkflow(workflow: WorkflowInput, endKey: string): WorkflowInput {
  const auto = autoLayout(
    {
      ...workflow,
      nodes: workflow.nodes.map((node) => ({ ...node, position: null })),
    },
    endKey,
  );
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => ({
      ...node,
      position: auto[node.key] || node.position,
    })),
  };
}

export function newNode(
  workflow: WorkflowInput,
  type: WorkflowNodeInput["type"],
  endKey: string,
  at: { x: number; y: number },
): { workflow: WorkflowInput; key: string } {
  const taken = new Set(workflow.nodes.map((node) => node.key));
  const key = uniqueKey(type === "branch" ? "decision" : type === "workflow" ? "run" : "stage", taken);
  const node: WorkflowNodeInput = {
    key,
    title: type === "branch" ? "New decision?" : type === "workflow" ? "Run another workflow" : "New stage",
    type,
    gate: "none",
    next: type === "branch" ? null : endKey,
    branches:
      type === "branch"
        ? [
            { label: "Yes", next: endKey },
            { label: "No", next: endKey },
          ]
        : [],
    skills: [],
    workflow: null,
    instructions: "",
    position: {
      x: Math.round(at.x - NODE_W / 2),
      y: Math.round(at.y - NODE_H / 2),
    },
  };
  return { workflow: { ...workflow, nodes: [...workflow.nodes, node] }, key };
}
