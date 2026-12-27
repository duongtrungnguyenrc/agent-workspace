import { memo, useEffect, useMemo, useRef, useState } from "react";
import { formatStatus } from "../lib/format";
import { statusTone, tone, typeTone } from "../lib/styles";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { MaximizeIcon, MinusIcon, PlusIcon, WaypointsIcon } from "lucide-react";
import { projectTree, type TicketTreeNode } from "../lib/tree";
import { formatVersionBadge } from "../lib/plan-history";
import type { TicketListItem } from "../types/kanban";
import { Badge } from "./Badge";

interface MindMapPageProps {
  tickets: TicketListItem[];
  onOpen: (id: number) => void;
}

interface GraphNode {
  id: string;
  node: TicketTreeNode;
  x: number;
  y: number;
}

interface GraphLink {
  id: string;
  source: GraphNode;
  target: GraphNode;
}

interface ViewportSize {
  width: number;
  height: number;
}

const xGap = 360;
const yGap = 184;
const nodeWidth = 272;
const nodeHeight = 160;
const fitPadding = 24;
const maxZoom = 5;
const fallbackViewport: ViewportSize = { width: 1180, height: 560 };

function toneFor(node: TicketTreeNode) {
  if (node.type === "task") return "teal";
  if (node.type === "feature") return "fuchsia";
  if (node.type === "orphan") return "amber";
  if (node.type === "project") return "violet";
  return "indigo";
}

function nodeKey(node: TicketTreeNode, path: string) {
  return node.ticket ? `${node.type}-${node.ticket.id}` : `${node.type}-${path}`;
}

function layoutTree(root: TicketTreeNode) {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  let leafIndex = 0;
  let maxX = 0;

  function visit(node: TicketTreeNode, depth: number, path: string): GraphNode {
    const children = node.children || [];
    const childNodes = children.map((child, index) => visit(child, depth + 1, `${path}-${index}`));
    const y = childNodes.length
      ? childNodes.reduce((sum, child) => sum + child.y, 0) / childNodes.length
      : leafIndex++ * yGap;
    const graphNode: GraphNode = {
      id: nodeKey(node, path),
      node,
      x: depth * xGap,
      y,
    };
    maxX = Math.max(maxX, graphNode.x);
    nodes.push(graphNode);
    for (const child of childNodes) {
      links.push({
        id: `${graphNode.id}-${child.id}`,
        source: graphNode,
        target: child,
      });
    }
    return graphNode;
  }

  visit(root, 0, "root");
  return {
    nodes,
    links,
    width: maxX + nodeWidth,
    height: (leafIndex - 1) * yGap + nodeHeight,
  };
}

function fitGraph(graph: ReturnType<typeof layoutTree>, viewport: ViewportSize) {
  const padding = Math.min(fitPadding, viewport.width / 4, viewport.height / 4);
  const zoom = Math.min(
    1,
    (viewport.width - padding * 2) / graph.width,
    (viewport.height - padding * 2) / graph.height,
  );
  return {
    x: (viewport.width - graph.width * zoom) / 2 + (nodeWidth / 2) * zoom,
    y: (viewport.height - graph.height * zoom) / 2 + (nodeHeight / 2) * zoom,
    zoom,
  };
}

type GraphView = ReturnType<typeof fitGraph>;

function zoomAt(view: GraphView, zoom: number, x: number, y: number): GraphView {
  const scale = zoom / view.zoom;
  return { x: x - (x - view.x) * scale, y: y - (y - view.y) * scale, zoom };
}

function GraphCard({ graphNode, onOpen }: { graphNode: GraphNode; onOpen: (id: number) => void }) {
  const { node } = graphNode;
  const toneName = toneFor(node);
  const statusToneValue = node.status !== "project" ? statusTone[node.status] : "violet";
  const typeToneValue = node.ticket ? typeTone[node.ticket.type] : toneName;
  const ticketId = node.ticket?.id;
  const versionBadge = formatVersionBadge(
    node.ticket?.plan_version,
    node.status === "closed" ? 0 : node.ticket?.pending_feedback_count,
  );
  const highlightReason =
    (node.status === "closed" ? null : node.ticket?.latest_pending_feedback) ||
    node.ticket?.latest_revision_reason ||
    null;
  const Container = ticketId === undefined ? "div" : "button";

  return (
    <foreignObject
      className="overflow-visible"
      width={nodeWidth}
      height={nodeHeight}
      x={graphNode.x - nodeWidth / 2}
      y={graphNode.y - nodeHeight / 2}
    >
      <Container
        className={cn(
          "grid h-full w-full min-w-0 grid-rows-[auto_1fr_auto_auto_auto] gap-1 rounded-xl border border-l-[3px] bg-card p-3 text-left text-card-foreground shadow-sm",
          node.ticket &&
            "cursor-pointer transition-shadow hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          versionBadge.hasPending
            ? "ring-2 ring-orange-500/60"
            : versionBadge.isRevised
              ? "ring-1 ring-amber-400/60"
              : undefined,
          tone(toneName).accent,
        )}
        type={node.ticket ? "button" : undefined}
        title={node.title}
        onClick={ticketId === undefined ? undefined : () => onOpen(ticketId)}
      >
        <span className="flex min-w-0 items-center justify-between gap-1">
          <span className="truncate font-mono text-[11px] font-semibold uppercase tracking-wide text-primary">
            {node.code}
          </span>
          {versionBadge.hasPending || versionBadge.isRevised ? (
            <Badge tone={versionBadge.hasPending ? "orange" : "amber"} className="shrink-0 px-1.5 py-0 text-[10px]">
              {versionBadge.hasPending ? versionBadge.pendingLabel : versionBadge.versionLabel}
            </Badge>
          ) : null}
        </span>
        <strong className="line-clamp-2 min-w-0 self-start break-words text-sm font-semibold leading-5">
          {node.title}
        </strong>
        {highlightReason ? (
          <span
            className={cn(
              "truncate rounded px-1.5 py-0.5 text-[10px] leading-4",
              versionBadge.hasPending
                ? "bg-orange-500/10 text-orange-700 dark:text-orange-300"
                : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
            )}
            title={highlightReason}
          >
            {highlightReason}
          </span>
        ) : (
          <span aria-hidden="true" />
        )}
        <span className="flex min-w-0 gap-1">
          <Badge tone={typeToneValue}>{node.typeLabel}</Badge>
          <Badge tone={statusToneValue}>
            {node.status === "project" ? node.statusLabel : formatStatus(node.status)}
          </Badge>
        </span>
        <span className="mt-auto grid grid-cols-[34px_minmax(0,1fr)] items-center gap-2">
          <span className="text-right text-xs text-muted-foreground tabular-nums">{node.progress}%</span>
          <span className="h-1.5 overflow-hidden rounded-full bg-muted">
            <i
              className={cn("block h-full rounded-full", tone(statusToneValue).fill)}
              style={{ width: `${node.progress}%` }}
            />
          </span>
        </span>
      </Container>
    </foreignObject>
  );
}

const GraphScene = memo(function GraphScene({
  graph,
  onOpen,
}: {
  graph: ReturnType<typeof layoutTree>;
  onOpen: MindMapPageProps["onOpen"];
}) {
  return (
    <>
      {graph.links.map(({ id, source, target }) => {
        const start = source.x + nodeWidth / 2;
        const end = target.x - nodeWidth / 2;
        const middle = (start + end) / 2;
        return (
          <path
            className="pointer-events-none fill-none stroke-muted-foreground/35 stroke-2"
            d={`M ${start} ${source.y} C ${middle} ${source.y}, ${middle} ${target.y}, ${end} ${target.y}`}
            key={id}
          />
        );
      })}
      {graph.nodes.map((node) => (
        <GraphCard graphNode={node} key={node.id} onOpen={onOpen} />
      ))}
    </>
  );
});

export function MindMapPage({ tickets, onOpen }: MindMapPageProps) {
  const graph = useMemo(() => layoutTree(projectTree(tickets)), [tickets]);
  const [viewport, setViewport] = useState<ViewportSize>(fallbackViewport);
  const defaultView = useMemo(() => fitGraph(graph, viewport), [graph, viewport]);
  const minZoom = defaultView.zoom / 2;
  const [view, setView] = useState(defaultView);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    viewX: number;
    viewY: number;
  } | null>(null);
  const storyCount = tickets.filter((ticket) => ticket.type === "group").length;
  const useCaseCount = tickets.filter((ticket) => ticket.type === "feature").length;
  const taskCount = tickets.filter((ticket) => ticket.type === "task").length;

  useEffect(() => {
    setView(defaultView);
  }, [defaultView]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const updateSize = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width && height) {
        setViewport((current) => (current.width === width && current.height === height ? current : { width, height }));
      }
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const rect = element.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      setView((current) =>
        zoomAt(current, Math.max(minZoom, Math.min(maxZoom, current.zoom * Math.exp(-delta * 0.002))), localX, localY),
      );
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [minZoom]);

  function zoomFromCenter(factor: number) {
    setView((current) =>
      zoomAt(
        current,
        Math.max(minZoom, Math.min(maxZoom, current.zoom * factor)),
        viewport.width / 2,
        viewport.height / 2,
      ),
    );
  }

  return (
    <Card className="mb-4 gap-0 overflow-hidden p-0">
      <header className="flex flex-col gap-3 border-b px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <WaypointsIcon className="size-4 text-primary" />
          <h2 className="m-0 text-sm font-semibold">Hierarchy graph</h2>
          <span className="text-xs text-muted-foreground">drag to pan, scroll to zoom</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="indigo">{storyCount} groups</Badge>
          <Badge tone="fuchsia">{useCaseCount} features</Badge>
          <Badge tone="teal">{taskCount} tasks</Badge>
          {tickets.length ? (
            <div role="group" aria-label="Graph zoom" className="flex items-center gap-1 rounded-lg border p-1">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Zoom out"
                disabled={view.zoom <= minZoom}
                onClick={() => zoomFromCenter(1 / 1.25)}
              >
                <MinusIcon />
              </Button>
              <span className="w-12 text-center text-xs tabular-nums text-muted-foreground">
                {Math.round(view.zoom * 100)}%
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Zoom in"
                disabled={view.zoom >= maxZoom}
                onClick={() => zoomFromCenter(1.25)}
              >
                <PlusIcon />
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setView(defaultView)}>
                <MaximizeIcon /> Fit
              </Button>
            </div>
          ) : null}
        </div>
      </header>

      <div
        className="relative h-[clamp(360px,65dvh,760px)] overflow-hidden bg-[radial-gradient(circle_at_1px_1px,var(--color-border)_1px,transparent_0)] [background-size:22px_22px] overscroll-contain"
        ref={viewportRef}
      >
        {tickets.length ? (
          <svg
            className="h-full w-full cursor-grab touch-none active:cursor-grabbing"
            role="group"
            aria-label="Ticket hierarchy graph"
            viewBox={`0 0 ${viewport.width} ${viewport.height}`}
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("button")) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              dragRef.current = {
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                viewX: view.x,
                viewY: view.y,
              };
            }}
            onPointerMove={(event) => {
              const drag = dragRef.current;
              if (!drag || drag.pointerId !== event.pointerId) return;
              setView((current) => ({
                ...current,
                x: drag.viewX + event.clientX - drag.x,
                y: drag.viewY + event.clientY - drag.y,
              }));
            }}
            onLostPointerCapture={() => {
              dragRef.current = null;
            }}
          >
            <g transform={`translate(${view.x}, ${view.y}) scale(${view.zoom})`}>
              <GraphScene graph={graph} onOpen={onOpen} />
            </g>
          </svg>
        ) : (
          <div className="grid h-full place-items-center text-center">
            <div className="grid gap-1">
              <strong className="text-base font-semibold">No tickets to visualize</strong>
              <span className="text-sm text-muted-foreground">
                Create a group ticket with use cases and tasks to populate the map.
              </span>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
