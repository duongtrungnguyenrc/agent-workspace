import { graphKey, type KnowledgeGraph } from "../components/knowledge-graph-model.ts";
import type { BranchHistoryTicket } from "../types/kanban.ts";
import type { BranchLifetimeEntry } from "./branch-history.ts";

export interface SnapshotDiff {
  kind: string;
  added: string[];
  removed: string[];
}

export interface BranchPlaybackFrame {
  graph: KnowledgeGraph;
  activeEntry: BranchLifetimeEntry;
  stepIndex: number;
  totalSteps: number;
  diff: { added: string[]; removed: string[] } | null;
  diffKind: string | null;
  createdNow: boolean;
  visibleTicketCount: number;
  parentKey: string | null;
  eventTone: string;
}

function normalizeLines(content: string | null | undefined): string[] {
  return String(content ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function diffSnapshotLines(
  previous: string | null | undefined,
  current: string | null | undefined,
  limit = 6,
): { added: string[]; removed: string[] } {
  const nextLines = normalizeLines(current);
  const prevLines = normalizeLines(previous);
  if (!prevLines.length) {
    return { added: nextLines.slice(0, limit), removed: [] };
  }
  const prevCounts = new Map<string, number>();
  for (const line of prevLines) prevCounts.set(line, (prevCounts.get(line) ?? 0) + 1);
  const nextCounts = new Map<string, number>();
  for (const line of nextLines) nextCounts.set(line, (nextCounts.get(line) ?? 0) + 1);

  const added: string[] = [];
  for (const line of nextLines) {
    const remaining = prevCounts.get(line) ?? 0;
    if (remaining > 0) prevCounts.set(line, remaining - 1);
    else if (added.length < limit) added.push(line);
  }
  const removed: string[] = [];
  for (const line of prevLines) {
    const remaining = nextCounts.get(line) ?? 0;
    if (remaining > 0) nextCounts.set(line, remaining - 1);
    else if (removed.length < limit) removed.push(line);
  }
  return { added, removed };
}

function isFeedbackCandidate(entry: BranchLifetimeEntry): boolean {
  if (entry.type === "ticket.plan_changes_requested") return true;
  if (entry.type === "ticket.local_review_changes_requested") return true;
  if (entry.type === "ticket.question_answered") return true;
  if (entry.type === "ticket.user_commented" && entry.actor !== "agent") return true;
  return false;
}

export interface EntityLifecycleStep {
  stepId: number;
  nodeKey: string;
  nodeName: string;
  nodeKind: string;
  revision: number | null;
  description: string;
  parentKey: string | null;
  edgeKey: string | null;
  predicate: string | null;
  epistemicStatus: string | null;
  truthDomain: string | null;
  label: string;
  tone: string;
}

export interface EntityPlaybackFrame {
  mode: "entity";
  graph: KnowledgeGraph;
  activeStep: EntityLifecycleStep;
  stepIndex: number;
  totalSteps: number;
  createdNow: boolean;
  visibleNodeCount: number;
  parentKey: string | null;
  eventTone: string;
}

const lifecycleStageOrder: Record<string, number> = {
  source_ticket: 0,
  source_artifact: 0,
  requirement: 1,
  specification: 1,
  decision: 2,
  invariant: 2,
  work_item: 3,
  agent_ticket: 3,
  executable_ticket: 3,
  repository: 4,
  module: 4,
  component: 4,
  api: 4,
  dependency: 4,
  evidence: 5,
};

function entityStepTone(kind: string, epistemicStatus: string | null): string {
  if (epistemicStatus === "inferred") return "orange";
  if (kind === "decision") return "violet";
  if (kind === "invariant") return "amber";
  if (kind === "api" || kind === "evidence") return "emerald";
  return "sky";
}

export function buildEntityLifecycleSteps(
  scopeGraph: KnowledgeGraph,
  rootKey: string,
): EntityLifecycleStep[] {
  if (!scopeGraph.nodes.size) return [];
  const startKey = scopeGraph.nodes.has(rootKey) ? rootKey : [...scopeGraph.nodes.keys()][0];
  const adjacency = new Map<string, Array<{ neighbor: string; edgeKey: string; edge: KnowledgeGraph["edges"] extends Map<string, infer E> ? E : never }>>();
  for (const key of scopeGraph.nodes.keys()) adjacency.set(key, []);
  for (const [edgeKey, edge] of scopeGraph.edges) {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    if (!scopeGraph.nodes.has(subject) || !scopeGraph.nodes.has(object)) continue;
    adjacency.get(subject)!.push({ neighbor: object, edgeKey, edge });
    adjacency.get(object)!.push({ neighbor: subject, edgeKey, edge });
  }

  const orderedKeys: Array<{
    key: string;
    parentKey: string | null;
    edgeKey: string | null;
    edge: (KnowledgeGraph["edges"] extends Map<string, infer E> ? E : never) | null;
  }> = [];
  const visited = new Set<string>([startKey]);
  let layer: Array<{
    key: string;
    parentKey: string | null;
    edgeKey: string | null;
    edge: (KnowledgeGraph["edges"] extends Map<string, infer E> ? E : never) | null;
  }> = [{ key: startKey, parentKey: null, edgeKey: null, edge: null }];

  while (layer.length) {
    orderedKeys.push(...layer);
    const nextLayerMap = new Map<
      string,
      {
        key: string;
        parentKey: string | null;
        edgeKey: string | null;
        edge: (KnowledgeGraph["edges"] extends Map<string, infer E> ? E : never) | null;
      }
    >();
    for (const item of layer) {
      for (const link of adjacency.get(item.key) ?? []) {
        if (visited.has(link.neighbor) || nextLayerMap.has(link.neighbor)) continue;
        nextLayerMap.set(link.neighbor, {
          key: link.neighbor,
          parentKey: item.key,
          edgeKey: link.edgeKey,
          edge: link.edge,
        });
      }
    }
    const nextLayer = [...nextLayerMap.values()].sort((a, b) => {
      const nodeA = scopeGraph.nodes.get(a.key)!;
      const nodeB = scopeGraph.nodes.get(b.key)!;
      const stageDiff = (lifecycleStageOrder[nodeA.kind] ?? 6) - (lifecycleStageOrder[nodeB.kind] ?? 6);
      if (stageDiff !== 0) return stageDiff;
      return nodeA.name.localeCompare(nodeB.name);
    });
    for (const item of nextLayer) visited.add(item.key);
    layer = nextLayer;
  }

  // Include any disconnected nodes in scope deterministically by lifecycle stage.
  const leftover = [...scopeGraph.nodes.keys()]
    .filter((key) => !visited.has(key))
    .sort((a, b) => {
      const nodeA = scopeGraph.nodes.get(a)!;
      const nodeB = scopeGraph.nodes.get(b)!;
      const stageDiff = (lifecycleStageOrder[nodeA.kind] ?? 6) - (lifecycleStageOrder[nodeB.kind] ?? 6);
      if (stageDiff !== 0) return stageDiff;
      return nodeA.name.localeCompare(nodeB.name);
    });
  for (const key of leftover) {
    orderedKeys.push({ key, parentKey: null, edgeKey: null, edge: null });
  }

  return orderedKeys.map((entry, idx) => {
    const node = scopeGraph.nodes.get(entry.key)!;
    const predicate = entry.edge?.predicate ?? null;
    const epistemicStatus = entry.edge?.epistemicStatus ?? null;
    const truthDomain = entry.edge && "truthDomain" in entry.edge ? (entry.edge.truthDomain ?? null) : null;
    const kindLabel = node.kind.replaceAll("_", " ");
    const label = predicate ? `${predicate.replaceAll("_", " ")} · ${kindLabel}` : `Root · ${kindLabel}`;
    return {
      stepId: idx + 1,
      nodeKey: entry.key,
      nodeName: node.name,
      nodeKind: node.kind,
      revision: node.ref?.revision ?? null,
      description: node.description ?? "",
      parentKey: entry.parentKey,
      edgeKey: entry.edgeKey,
      predicate,
      epistemicStatus,
      truthDomain,
      label,
      tone: entityStepTone(node.kind, epistemicStatus),
    };
  });
}

export function projectEntityBranchAtStep(
  scopeGraph: KnowledgeGraph,
  steps: readonly EntityLifecycleStep[],
  rawStepIndex: number,
): EntityPlaybackFrame {
  const totalSteps = steps.length;
  if (!totalSteps) {
    throw new Error("Cannot project entity branch playback without steps");
  }
  const stepIndex = Math.max(0, Math.min(totalSteps - 1, rawStepIndex));
  const visibleKeys = new Set(steps.slice(0, stepIndex + 1).map((step) => step.nodeKey));
  const nodes = new Map([...scopeGraph.nodes].filter(([key]) => visibleKeys.has(key)));
  const edges = new Map(
    [...scopeGraph.edges].filter(
      ([, edge]) => visibleKeys.has(graphKey(edge.subject)) && visibleKeys.has(graphKey(edge.object)),
    ),
  );
  const activeStep = steps[stepIndex];
  const trail: KnowledgeGraph["trail"] = [];
  if (activeStep.parentKey && activeStep.edgeKey && nodes.has(activeStep.parentKey) && edges.has(activeStep.edgeKey)) {
    trail.push({ node: activeStep.parentKey }, { node: activeStep.nodeKey, edge: activeStep.edgeKey });
  } else if (nodes.has(activeStep.nodeKey)) {
    trail.push({ node: activeStep.nodeKey });
  }
  return {
    mode: "entity",
    graph: { nodes, edges, trail },
    activeStep,
    stepIndex,
    totalSteps,
    createdNow: true,
    visibleNodeCount: nodes.size,
    parentKey: activeStep.parentKey && nodes.has(activeStep.parentKey) ? activeStep.parentKey : null,
    eventTone: activeStep.tone,
  };
}

export function pickDefaultPlaybackRoot(graph: KnowledgeGraph, activeKey?: string): string | undefined {
  if (activeKey && graph.nodes.get(activeKey)?.kind === "board_ticket") {
    return activeKey;
  }
  const ticketKeys = [...graph.nodes]
    .filter(([, node]) => node.kind === "board_ticket")
    .map(([key]) => key);
  if (!ticketKeys.length) return undefined;

  const ticketKeySet = new Set(ticketKeys);
  const adjacency = new Map<string, string[]>(ticketKeys.map((key) => [key, []]));
  const hasParentInSet = new Set<string>();
  for (const edge of graph.edges.values()) {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    if (!ticketKeySet.has(subject) || !ticketKeySet.has(object)) continue;
    adjacency.get(subject)!.push(object);
    adjacency.get(object)!.push(subject);
    if (edge.predicate === "child_of") hasParentInSet.add(subject);
  }

  const visited = new Set<string>();
  let bestComponent: { keys: string[]; activityScore: number; minTicketId: number } | undefined;
  const ticketIdOf = (key: string) => {
    const node = graph.nodes.get(key);
    return node?.kind === "board_ticket" ? node.ticketId : Number.MAX_SAFE_INTEGER;
  };
  const activityOf = (key: string) => {
    const node = graph.nodes.get(key);
    if (node?.kind !== "board_ticket") return 0;
    return (node.planVersion ?? 0) + (node.pendingFeedbackCount ?? 0);
  };

  for (const start of ticketKeys) {
    if (visited.has(start)) continue;
    const component: string[] = [];
    const queue = [start];
    visited.add(start);
    let activityScore = 0;
    let minTicketId = Number.MAX_SAFE_INTEGER;
    while (queue.length) {
      const current = queue.shift()!;
      component.push(current);
      activityScore += activityOf(current);
      minTicketId = Math.min(minTicketId, ticketIdOf(current));
      for (const next of adjacency.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    if (
      !bestComponent ||
      component.length > bestComponent.keys.length ||
      (component.length === bestComponent.keys.length && activityScore > bestComponent.activityScore) ||
      (component.length === bestComponent.keys.length &&
        activityScore === bestComponent.activityScore &&
        minTicketId < bestComponent.minTicketId)
    ) {
      bestComponent = { keys: component, activityScore, minTicketId };
    }
  }

  if (!bestComponent) return undefined;
  const roots = bestComponent.keys.filter((key) => !hasParentInSet.has(key));
  const candidates = roots.length ? roots : bestComponent.keys;
  candidates.sort((a, b) => ticketIdOf(a) - ticketIdOf(b));
  return candidates[0];
}

export function projectBranchAtStep(
  baseGraph: KnowledgeGraph,
  chronologicalEntries: readonly BranchLifetimeEntry[],
  rawStepIndex: number,
  tickets: readonly BranchHistoryTicket[] = [],
): BranchPlaybackFrame {
  const totalSteps = chronologicalEntries.length;
  if (!totalSteps) {
    throw new Error("Cannot project branch playback without history entries");
  }
  const stepIndex = Math.max(0, Math.min(totalSteps - 1, rawStepIndex));
  const v1BaselineByTicket = new Map<number, Array<{ kind: string; content: string }>>();
  for (const ticket of tickets) {
    const v1 = ticket.plan_history.find((entry) => entry.version === 1);
    if (!v1 || !ticket.revisions?.length) continue;
    const revById = new Map(ticket.revisions.map((rev) => [rev.id, rev]));
    const matched = v1.revision_ids.flatMap((revId) => {
      const rev = revById.get(revId);
      return rev ? [{ kind: rev.kind, content: rev.content }] : [];
    });
    const resolved = matched.length
      ? matched
      : ticket.revisions
          .filter((rev) => rev.version_id === v1.id)
          .map((rev) => ({ kind: rev.kind, content: rev.content }));
    if (resolved.length) v1BaselineByTicket.set(ticket.id, resolved);
  }
  const seenTicketIds = new Set<number>();
  const ticketState = new Map<
    number,
    {
      planVersion: number;
      pending: Map<number, string>;
      latestReason?: string;
      snapshots: Map<string, string>;
    }
  >();

  const ensureTicket = (ticketId: number) => {
    let state = ticketState.get(ticketId);
    if (!state) {
      state = { planVersion: 0, pending: new Map(), snapshots: new Map() };
      ticketState.set(ticketId, state);
    }
    return state;
  };

  let previousTicketId: number | null = null;
  let activeDiff: { added: string[]; removed: string[] } | null = null;
  let activeDiffKind: string | null = null;
  let createdNow = false;

  for (let i = 0; i <= stepIndex; i += 1) {
    const entry = chronologicalEntries[i];
    const isActive = i === stepIndex;
    const state = ensureTicket(entry.ticketId);
    const wasSeen = seenTicketIds.has(entry.ticketId);
    seenTicketIds.add(entry.ticketId);
    if (isActive) createdNow = !wasSeen;

    if (!wasSeen && state.planVersion === 0) {
      const v1Baseline = v1BaselineByTicket.get(entry.ticketId);
      if (v1Baseline?.length) {
        state.planVersion = 1;
        for (const rev of v1Baseline) {
          state.snapshots.set(rev.kind, rev.content);
        }
        if (isActive && entry.type === "ticket.created") {
          const initialSnap =
            v1Baseline.find((rev) => rev.kind === "execution_plan") ??
            v1Baseline.find((rev) => rev.kind === "specification") ??
            v1Baseline[0];
          if (initialSnap) {
            const computed = diffSnapshotLines(undefined, initialSnap.content);
            if (computed.added.length || computed.removed.length) {
              activeDiff = computed;
              activeDiffKind = initialSnap.kind;
            }
          }
        }
      }
    }

    if (!isActive && entry.ticketId !== chronologicalEntries[stepIndex].ticketId) {
      previousTicketId = entry.ticketId;
    }

    if (isFeedbackCandidate(entry)) {
      state.pending.set(entry.id, entry.summary || entry.label);
    }

    if (entry.category === "version") {
      const nextVersion = entry.versionNumber ?? Math.max(1, state.planVersion + 1);
      state.planVersion = Math.max(state.planVersion, nextVersion);

      const reasonIds = Array.isArray(entry.payload.reason_event_ids) ? entry.payload.reason_event_ids : [];
      for (const rawId of reasonIds) {
        if (typeof rawId === "number") state.pending.delete(rawId);
      }
      for (const candidateId of [...state.pending.keys()]) {
        const candidate = chronologicalEntries.find((item) => item.id === candidateId);
        if (candidate?.addressedInVersion === nextVersion) {
          state.pending.delete(candidateId);
        }
      }

      const reasonText = entry.versionReasons.at(-1)?.text;
      if (reasonText) state.latestReason = reasonText;

      const targetKind =
        entry.type === "ticket.spec_updated"
          ? "specification"
          : entry.type === "ticket.plan_updated" || entry.type === "ticket.plan_created"
            ? "execution_plan"
            : null;
      const matchingSnapshots = targetKind
        ? entry.versionSnapshots.filter((s) => s.kind === targetKind)
        : [];
      const selectedSnapshots = matchingSnapshots.length ? matchingSnapshots : entry.versionSnapshots;
      const preferredSnapshot =
        (targetKind ? selectedSnapshots.find((s) => s.kind === targetKind) : undefined) ??
        selectedSnapshots.find((s) => s.kind === "execution_plan") ??
        selectedSnapshots[0];
      for (const snapshot of selectedSnapshots) {
        const prevContent = state.snapshots.get(snapshot.kind);
        if (isActive && preferredSnapshot && snapshot.id === preferredSnapshot.id) {
          const computed = diffSnapshotLines(prevContent, snapshot.content);
          if (computed.added.length || computed.removed.length) {
            activeDiff = computed;
            activeDiffKind = snapshot.kind;
          }
        }
        state.snapshots.set(snapshot.kind, snapshot.content);
      }
    }
  }

  const activeEntry = chronologicalEntries[stepIndex];
  const nodes = new Map<string, KnowledgeGraph["nodes"] extends Map<string, infer V> ? V : never>();
  for (const [key, node] of baseGraph.nodes) {
    if (node.kind !== "board_ticket") {
      nodes.set(key, node);
      continue;
    }
    if (!seenTicketIds.has(node.ticketId)) continue;
    const state = ticketState.get(node.ticketId);
    const pendingValues = state ? [...state.pending.values()] : [];
    nodes.set(key, {
      ...node,
      planVersion: state && state.planVersion > 0 ? state.planVersion : undefined,
      pendingFeedbackCount: pendingValues.length > 0 ? pendingValues.length : undefined,
      latestPendingFeedback: pendingValues.length > 0 ? pendingValues.at(-1) : undefined,
      latestRevisionReason: state?.latestReason,
    });
  }

  const edges = new Map<string, KnowledgeGraph["edges"] extends Map<string, infer E> ? E : never>();
  for (const [key, edge] of baseGraph.edges) {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    if (nodes.has(subject) && nodes.has(object)) {
      edges.set(key, edge);
    }
  }

  const activeKey = `board-ticket/${activeEntry.ticketId}`;
  const prevKey = previousTicketId !== null ? `board-ticket/${previousTicketId}` : null;
  let parentKey: string | null = null;
  for (const edge of baseGraph.edges.values()) {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    if (edge.predicate === "child_of" && subject === activeKey && nodes.has(object)) {
      parentKey = object;
      break;
    }
  }
  if (!parentKey && prevKey && prevKey !== activeKey && nodes.has(prevKey)) {
    const hasLink = [...edges.values()].some((edge) => {
      const subject = graphKey(edge.subject);
      const object = graphKey(edge.object);
      return (subject === prevKey && object === activeKey) || (subject === activeKey && object === prevKey);
    });
    if (hasLink) parentKey = prevKey;
  }

  const trail: KnowledgeGraph["trail"] = [];
  if (nodes.has(activeKey)) {
    if (prevKey && prevKey !== activeKey && nodes.has(prevKey)) {
      const connectingEdge = [...edges].find(([, edge]) => {
        const subject = graphKey(edge.subject);
        const object = graphKey(edge.object);
        return (subject === prevKey && object === activeKey) || (subject === activeKey && object === prevKey);
      });
      if (connectingEdge) {
        trail.push({ node: prevKey }, { node: activeKey, edge: connectingEdge[0] });
      } else {
        trail.push({ node: activeKey });
      }
    } else {
      trail.push({ node: activeKey });
    }
  }

  return {
    graph: { nodes, edges, trail },
    activeEntry,
    stepIndex,
    totalSteps,
    diff: activeDiff,
    diffKind: activeDiffKind,
    createdNow,
    visibleTicketCount: seenTicketIds.size,
    parentKey,
    eventTone: activeEntry.tone,
  };
}
