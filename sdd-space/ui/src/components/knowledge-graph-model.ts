type SddRef = { id: string; revision: number; contentHash: string };
type KnowledgeOverview = any;
type KnowledgeResults = any;
import type { TicketListItem } from "../types/kanban";

export type KnowledgeNode = any;
export type KnowledgeEdge = any;
export type Position = { x: number; y: number; z: number };
type BoardTicket = Pick<TicketListItem, "id" | "parent_id" | "title"> &
  Partial<
    Pick<
      TicketListItem,
      | "status"
      | "raw_requirement"
      | "specification"
      | "execution_plan"
      | "plan_version"
      | "pending_feedback_count"
      | "latest_revision_reason"
      | "latest_pending_feedback"
    >
  >;

type TicketNode = {
  kind: "board_ticket";
  ticketId: number;
  name: string;
  description?: string;
  status?: TicketListItem["status"];
  planVersion?: number;
  pendingFeedbackCount?: number;
  latestRevisionReason?: string;
  latestPendingFeedback?: string;
  ref?: never;
  sources?: never;
};

type TicketRelationship = {
  subject: string;
  object: string;
  predicate: "child_of";
  epistemicStatus: "recorded";
  provenance: [];
  ref?: never;
};

type GraphNode = any;
type GraphEdge = KnowledgeEdge | TicketRelationship;
type TrailStep = { node: string; edge?: string };

export type KnowledgeGraph = {
  nodes: Map<string, GraphNode>;
  edges: Map<string, GraphEdge>;
  trail: TrailStep[];
};

export const graphKey = (ref: SddRef | string) =>
  typeof ref === "string" ? ref : `${ref.id}:${ref.revision}:${ref.contentHash}`;
const ticketKey = (id: number) => `board-ticket/${id}`;

export function matchingTicketKeys(tickets: readonly BoardTicket[], query: string) {
  const text = query.trim().toLowerCase();
  return new Set(
    tickets
      .filter((ticket) =>
        [
          `SDD-${ticket.id}`,
          ticket.title,
          ticket.status,
          ticket.raw_requirement,
          ticket.specification,
          ticket.execution_plan,
          ticket.latest_revision_reason,
          ticket.latest_pending_feedback,
        ].some((field) => field?.toLowerCase().includes(text)),
      )
      .map((ticket) => ticketKey(ticket.id)),
  );
}
export const activeNode = (graph: KnowledgeGraph) => graph.trail.at(-1)?.node ?? "";

export function adjacentEdges(graph: KnowledgeGraph, node: string) {
  return [...graph.edges].flatMap(([key, edge]) => {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    if (subject !== node && object !== node) return [];
    return [{ key, edge, neighbor: subject === node ? object : subject, incoming: subject !== node }];
  });
}

export function followEdge(graph: KnowledgeGraph, edgeKey: string): KnowledgeGraph {
  const next = adjacentEdges(graph, activeNode(graph)).find(({ key }) => key === edgeKey);
  return next ? { ...graph, trail: [...graph.trail, { node: next.neighbor, edge: next.key }] } : graph;
}

export function rewindTrail(graph: KnowledgeGraph, index: number): KnowledgeGraph {
  if (index < 0 || index >= graph.trail.length) return graph;
  return { ...graph, trail: graph.trail.slice(0, index + 1) };
}

export function focusNode(graph: KnowledgeGraph, destination: string): KnowledgeGraph {
  const start = activeNode(graph);
  if (!graph.nodes.has(destination) || start === destination) return graph;
  if (!start) return { ...graph, trail: [{ node: destination }] };
  const historyIndex = graph.trail.map(({ node }) => node).lastIndexOf(destination);
  if (historyIndex >= 0) return rewindTrail(graph, historyIndex);

  const adjacency = new Map<string, { key: string; neighbor: string }[]>();
  for (const [key, edge] of graph.edges) {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    for (const [node, neighbor] of [
      [subject, object],
      [object, subject],
    ]) {
      const neighbors = adjacency.get(node) ?? [];
      neighbors.push({ key, neighbor });
      adjacency.set(node, neighbors);
    }
  }
  const queue: Array<{ node: string; steps: TrailStep[] }> = [{ node: start, steps: [] }];
  const visited = new Set([start]);
  for (const { node, steps } of queue) {
    for (const { key, neighbor } of adjacency.get(node) ?? []) {
      if (visited.has(neighbor)) continue;
      const next = [...steps, { node: neighbor, edge: key }];
      if (neighbor === destination) return { ...graph, trail: [...graph.trail, ...next] };
      visited.add(neighbor);
      queue.push({ node: neighbor, steps: next });
    }
  }
  return { ...graph, trail: [{ node: destination }] };
}

export function overviewGraph(overview: KnowledgeOverview, tickets: readonly BoardTicket[] = []): KnowledgeGraph {
  const nodes = new Map<string, GraphNode>(
    overview.nodes.map((node: any) => [graphKey(node.ref), { ...node, position: { x: 0, y: 0, z: 0 } }]),
  );
  for (const ticket of tickets) {
    nodes.set(ticketKey(ticket.id), {
      kind: "board_ticket",
      ticketId: ticket.id,
      name: ticket.title,
      description: ticket.raw_requirement || ticket.specification || undefined,
      status: ticket.status,
      planVersion: ticket.plan_version && ticket.plan_version > 0 ? ticket.plan_version : undefined,
      pendingFeedbackCount:
        ticket.status !== "closed" && ticket.pending_feedback_count && ticket.pending_feedback_count > 0
          ? ticket.pending_feedback_count
          : undefined,
      latestRevisionReason: ticket.latest_revision_reason || undefined,
      latestPendingFeedback: ticket.status === "closed" ? undefined : ticket.latest_pending_feedback || undefined,
      position: { x: 0, y: 0, z: 0 },
    });
  }
  const edges = new Map<string, GraphEdge>();
  const adjacency = new Map([...nodes.keys()].map((key) => [key, new Set<string>()]));
  function connect(key: string, edge: GraphEdge) {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    if (!nodes.has(subject) || !nodes.has(object)) return;
    edges.set(key, edge);
    adjacency.get(subject)!.add(object);
    adjacency.get(object)!.add(subject);
  }
  for (const edge of overview.relationships) connect(graphKey(edge.ref), edge);
  for (const ticket of tickets) {
    if (ticket.parent_id === null || ticket.parent_id === ticket.id) continue;
    connect(`board-parent/${ticket.id}`, {
      subject: ticketKey(ticket.id),
      object: ticketKey(ticket.parent_id),
      predicate: "child_of",
      epistemicStatus: "recorded",
      provenance: [],
    });
  }

  const remaining = new Set(nodes.keys());
  const ordered = [...nodes.keys()].sort(
    (a, b) => adjacency.get(b)!.size - adjacency.get(a)!.size || a.localeCompare(b),
  );
  const clusters: Array<{ keys: string[]; radius: number }> = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (const root of ordered) {
    if (!remaining.delete(root)) continue;
    const levels: string[][] = [[root]];
    for (let depth = 0; depth < levels.length; depth++) {
      const next: string[] = [];
      for (const key of levels[depth]) {
        for (const neighbor of adjacency.get(key)!) {
          if (remaining.delete(neighbor)) next.push(neighbor);
        }
      }
      if (next.length) levels.push(next);
    }
    let radius = 0;
    for (let depth = 1; depth < levels.length; depth++) {
      const level = levels[depth];
      radius = Math.max(radius + 3, Math.sqrt(level.length) * 1.25);
      for (const [index, key] of level.entries()) {
        const y = 1 - (2 * (index + 0.5)) / level.length;
        const ring = Math.sqrt(1 - y * y);
        const angle = (index + depth * 1.5) * goldenAngle;
        nodes.get(key)!.position = {
          x: radius * ring * Math.cos(angle),
          y: radius * y,
          z: radius * ring * Math.sin(angle),
        };
      }
    }
    clusters.push({ keys: levels.flat(), radius });
  }
  // Keep disconnected components spatially separate. Their internal layout is stable across filtering.
  const spacing = clusters.reduce((size, cluster) => Math.max(size, cluster.radius * 2 + 4), 3);
  const side = Math.ceil(Math.cbrt(clusters.length));
  for (const [index, cluster] of clusters.entries()) {
    for (const key of cluster.keys) {
      const { position } = nodes.get(key)!;
      position.x += (index % side) * spacing;
      position.y += (Math.floor(index / side) % side) * spacing;
      position.z += Math.floor(index / (side * side)) * spacing;
    }
  }
  return { nodes, edges, trail: [] };
}

export function narrowGraph(graph: KnowledgeGraph, ids: Set<string>, includeNeighbors = false): KnowledgeGraph {
  const keys = new Set([...graph.nodes].filter(([key, node]) => ids.has(node.ref?.id ?? key)).map(([key]) => key));
  if (includeNeighbors) {
    const matches = new Set(keys);
    for (const edge of graph.edges.values()) {
      const subject = graphKey(edge.subject);
      const object = graphKey(edge.object);
      if (matches.has(subject) || matches.has(object)) {
        keys.add(subject);
        keys.add(object);
      }
    }
  }
  const nodes = new Map([...graph.nodes].filter(([key]) => keys.has(key)));
  const edges = new Map(
    [...graph.edges].filter(([, edge]) => keys.has(graphKey(edge.subject)) && keys.has(graphKey(edge.object))),
  );
  return { ...graph, nodes, edges, trail: [] };
}

export function matchedNodeIds(graph: KnowledgeGraph, matches: KnowledgeResults["matches"]) {
  const ids = new Set<string>();
  const sources = new Set<string>();
  for (const match of matches) {
    const record = match.record;
    if (record.type === "entity") ids.add(record.entity.ref.id);
    if (record.type === "claim") ids.add(record.claim.subject.id);
    if (record.type === "evidence" && match.subjectId) ids.add(match.subjectId);
    if (record.type === "source") sources.add(graphKey(record.source.ref));
  }
  if (sources.size) {
    for (const node of graph.nodes.values()) {
      if (node.ref && node.sources?.some((source: any) => sources.has(graphKey(source)))) ids.add(node.ref.id);
    }
    for (const edge of graph.edges.values()) {
      if (edge.ref && edge.provenance.some(({ snapshot }: { snapshot: any }) => sources.has(graphKey(snapshot)))) {
        ids.add(edge.subject.id);
        ids.add(edge.object.id);
      }
    }
  }
  return ids;
}

function distancesFrom(graph: KnowledgeGraph, root: string, depth: number) {
  const distances = new Map<string, number>();
  if (!graph.nodes.has(root)) return distances;
  const adjacency = new Map<string, string[]>();
  for (const edge of graph.edges.values()) {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    for (const [from, to] of [
      [subject, object],
      [object, subject],
    ]) {
      const neighbors = adjacency.get(from) ?? [];
      neighbors.push(to);
      adjacency.set(from, neighbors);
    }
  }
  const queue = [root];
  distances.set(root, 0);
  for (const key of queue) {
    const distance = distances.get(key)!;
    if (distance >= depth) continue;
    for (const neighbor of adjacency.get(key) ?? []) {
      if (distances.has(neighbor)) continue;
      distances.set(neighbor, distance + 1);
      queue.push(neighbor);
    }
  }
  return distances;
}

export function isolateBranch(graph: KnowledgeGraph, root: string, depth: number): KnowledgeGraph {
  const distances = distancesFrom(graph, root, depth);
  if (!distances.size) return graph;
  const nodes = new Map([...graph.nodes].filter(([key]) => distances.has(key)));
  const edges = new Map(
    [...graph.edges].filter(
      ([, edge]) => distances.has(graphKey(edge.subject)) && distances.has(graphKey(edge.object)),
    ),
  );
  return { nodes, edges, trail: [{ node: root }] };
}

export function relatedWorkItems(graph: KnowledgeGraph, root: string) {
  const distances = distancesFrom(graph, root, 2);
  return [...distances]
    .flatMap(([key, distance]) => {
      const node = graph.nodes.get(key);
      return node?.kind === "work_item" ? [{ node, distance }] : [];
    })
    .sort((a, b) => a.distance - b.distance || a.node.name.localeCompare(b.node.name));
}

export function prioritizeGraphNodes(graph: KnowledgeGraph): string[] {
  const active = activeNode(graph);
  const neighbors = active ? new Set(adjacentEdges(graph, active).map(({ neighbor }) => neighbor)) : new Set<string>();
  const degree = new Map<string, number>();
  for (const edge of graph.edges.values()) {
    const subject = graphKey(edge.subject);
    const object = graphKey(edge.object);
    degree.set(subject, (degree.get(subject) ?? 0) + 1);
    degree.set(object, (degree.get(object) ?? 0) + 1);
  }
  const rank = (key: string) => {
    if (key === active) return 0;
    if (neighbors.has(key)) return 1;
    const node = graph.nodes.get(key);
    if (node?.kind === "board_ticket" && (node.pendingFeedbackCount ?? 0) > 0) return 2;
    if (node?.kind === "board_ticket" && (node.planVersion ?? 0) > 1) return 3;
    return 4;
  };
  return [...graph.nodes.keys()].sort(
    (a, b) => rank(a) - rank(b) || (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a.localeCompare(b),
  );
}

export function detectLowPowerDevice(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return true;
  } catch {
    /* Ignore matchMedia failures. */
  }
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 8 : 8;
  const memory =
    typeof navigator !== "undefined" ? ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) : 8;
  return cores <= 4 || memory <= 4;
}

export function sliceGraphNodes(graph: KnowledgeGraph, visibleKeys: ReadonlySet<string>): KnowledgeGraph {
  const nodes = new Map([...graph.nodes].filter(([key]) => visibleKeys.has(key)));
  const edges = new Map(
    [...graph.edges].filter(
      ([, edge]) => visibleKeys.has(graphKey(edge.subject)) && visibleKeys.has(graphKey(edge.object)),
    ),
  );
  const trail = graph.trail.filter((step) => visibleKeys.has(step.node));
  return { nodes, edges, trail };
}
