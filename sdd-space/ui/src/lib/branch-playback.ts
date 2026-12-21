import { graphKey, type KnowledgeGraph } from "../components/knowledge-graph-model.ts";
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

export function projectBranchAtStep(
  baseGraph: KnowledgeGraph,
  chronologicalEntries: readonly BranchLifetimeEntry[],
  rawStepIndex: number,
): BranchPlaybackFrame {
  const totalSteps = chronologicalEntries.length;
  if (!totalSteps) {
    throw new Error("Cannot project branch playback without history entries");
  }
  const stepIndex = Math.max(0, Math.min(totalSteps - 1, rawStepIndex));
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

      const preferredSnapshot =
        entry.versionSnapshots.find((s) => s.kind === "execution_plan") ?? entry.versionSnapshots[0];
      for (const snapshot of entry.versionSnapshots) {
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
  const trail: KnowledgeGraph["trail"] = [];
  if (nodes.has(activeKey)) {
    const prevKey = previousTicketId !== null ? `board-ticket/${previousTicketId}` : null;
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
  };
}
