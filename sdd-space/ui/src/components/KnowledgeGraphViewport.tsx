import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Maximize2Icon, Minimize2Icon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  activeNode,
  adjacentEdges,
  detectLowPowerDevice,
  prioritizeGraphNodes,
  sliceGraphNodes,
  type KnowledgeGraph,
} from "./knowledge-graph-model";
import {
  createGraphViewport,
  type FocusProjection,
  type GraphViewport,
  type PlaybackVisualSignal,
} from "./knowledge-graph-renderer";

function positionPopup(element: HTMLDivElement | null, point?: FocusProjection) {
  if (!element) return false;
  if (!point) {
    element.style.visibility = "hidden";
    return false;
  }
  const { x, y, radius, width, height } = point;
  const margin = 8;
  const gap = radius + 12;
  const panelWidth = element.offsetWidth;
  const panelHeight = element.offsetHeight;
  const maxX = Math.max(margin, width - panelWidth - margin);
  const maxY = Math.max(margin, height - panelHeight - margin);
  const right = x + gap;
  const left = x - gap - panelWidth;
  let positionX = right <= maxX ? right : left;
  let positionY = y - panelHeight / 2;
  if (positionX < margin) {
    positionX = x - panelWidth / 2;
    positionY = y + gap <= maxY ? y + gap : y - gap - panelHeight;
  }
  const top = Math.max(margin, Math.min(maxY, positionY));
  const offset = Math.max(margin, Math.min(maxX, positionX));
  element.style.transform = `translate3d(${Math.round(offset)}px,${Math.round(top)}px,0)`;
  element.style.visibility = "visible";
  return true;
}

export default function KnowledgeGraphViewport({
  graph,
  selectedEdge,
  playback,
  fitScope,
  actions,
  overlay,
  inspector,
  fullscreen = false,
  lowPower,
  onToggleLowPower,
  onToggleFullscreen,
  onNode,
  onEdge,
  onUnavailable,
}: {
  graph: KnowledgeGraph;
  selectedEdge?: string;
  playback?: PlaybackVisualSignal;
  fitScope: KnowledgeGraph;
  actions?: ReactNode;
  overlay?: ReactNode;
  inspector?: ReactNode;
  fullscreen?: boolean;
  lowPower?: boolean;
  onToggleLowPower?: () => void;
  onToggleFullscreen?: () => void;
  onNode: (key: string) => void;
  onEdge: (key: string) => void;
  onUnavailable: (reason: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const focus = activeNode(graph);
  const node = graph.nodes.get(focus);
  const [dismissed, setDismissed] = useState<string>();
  const showPopup = node && !overlay && dismissed !== focus;
  const viewport = useRef<GraphViewport | null>(null);
  const callbacks = useRef({ onNode, onEdge, onUnavailable });
  useEffect(() => {
    callbacks.current = { onNode, onEdge, onUnavailable };
  }, [onNode, onEdge, onUnavailable]);
  const [ready, setReady] = useState(0);
  const [software, setSoftware] = useState(false);
  const [autoLowPower] = useState(() => detectLowPowerDevice());
  const effectiveLowPower = lowPower ?? autoLowPower;
  const [hasEnteredView, setHasEnteredView] = useState(() => typeof IntersectionObserver === "undefined");
  const [inView, setInView] = useState(true);
  const [backend, setBackend] = useState<GraphViewport["backend"]>();

  // Progressive chunked node streaming so large graphs stay responsive on old devices.
  const chunkSize = effectiveLowPower ? 24 : 64;
  const totalNodes = graph.nodes.size;
  const [loadedCount, setLoadedCount] = useState(chunkSize);
  const prioritizedKeys = useMemo(
    () => (totalNodes > chunkSize ? prioritizeGraphNodes(graph) : []),
    [graph, totalNodes, chunkSize],
  );
  const effectiveLoadedCount = totalNodes <= chunkSize ? totalNodes : Math.min(totalNodes, loadedCount);
  const streamedGraph = useMemo(() => {
    if (totalNodes <= chunkSize || effectiveLoadedCount >= totalNodes) return graph;
    return sliceGraphNodes(graph, new Set(prioritizedKeys.slice(0, effectiveLoadedCount)));
  }, [graph, totalNodes, chunkSize, prioritizedKeys, effectiveLoadedCount]);

  useEffect(() => {
    if (totalNodes <= chunkSize) {
      setLoadedCount(totalNodes);
      return;
    }
    setLoadedCount((current) => Math.max(chunkSize, Math.min(current, totalNodes)));
  }, [totalNodes, chunkSize]);

  useEffect(() => {
    if (!hasEnteredView || effectiveLoadedCount >= totalNodes) return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const advance = () => setLoadedCount((current) => Math.min(totalNodes, current + chunkSize));
    if (win.requestIdleCallback) {
      const id = win.requestIdleCallback(advance, { timeout: 120 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(advance, 16);
    return () => window.clearTimeout(timer);
  }, [hasEnteredView, effectiveLoadedCount, totalNodes, chunkSize]);

  // Lazy-mount the 3D renderer when scrolled near the viewport, and pause when off-screen.
  useEffect(() => {
    const element = container.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setHasEnteredView(true);
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        const visible = Boolean(entry?.isIntersecting);
        setInView(visible);
        if (visible) setHasEnteredView(true);
      },
      { rootMargin: "120px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    viewport.current?.setPaused(!inView);
  }, [inView, ready]);

  useEffect(() => {
    if (!hasEnteredView || !host.current) return;
    try {
      viewport.current = createGraphViewport(
        host.current,
        (key) => {
          setDismissed(undefined);
          callbacks.current.onNode(key);
        },
        (key) => callbacks.current.onEdge(key),
        (reason) => {
          if (!software) setSoftware(true);
          else callbacks.current.onUnavailable(reason);
        },
        (point) => positionPopup(popup.current, point),
        software,
        effectiveLowPower,
      );
      viewport.current.setPaused(!inView);
      setBackend(viewport.current.backend);
      setReady((value) => value + 1);
    } catch (error) {
      if (!software) setSoftware(true);
      else
        callbacks.current.onUnavailable(error instanceof Error ? error.message : "Unable to initialize 3D rendering.");
    }
    return () => {
      viewport.current?.dispose();
      viewport.current = null;
    };
  }, [hasEnteredView, software, effectiveLowPower]);

  useEffect(() => {
    viewport.current?.update(streamedGraph, selectedEdge, playback);
  }, [streamedGraph, selectedEdge, playback, ready, dismissed]);

  useEffect(() => {
    viewport.current?.cameraAction("fit");
  }, [fitScope, ready]);

  return (
    <div ref={container} className="min-w-0 overflow-hidden rounded-lg border bg-card">
      <div role="group" aria-label="Camera controls" className="flex flex-wrap items-center gap-1.5 border-b p-2">
        <Button
          size="icon-sm"
          variant="outline"
          aria-label="Zoom in"
          onClick={() => viewport.current?.cameraAction("in")}
        >
          <PlusIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label="Zoom out"
          onClick={() => viewport.current?.cameraAction("out")}
        >
          <MinusIcon />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Focus selected"
          disabled={!node}
          onClick={() => {
            setDismissed(undefined);
            viewport.current?.cameraAction("focus");
          }}
        >
          Focus
        </Button>
        <Button size="sm" variant="ghost" aria-label="Fit graph" onClick={() => viewport.current?.cameraAction("fit")}>
          Fit view
        </Button>
        {onToggleLowPower ? (
          <Button
            size="sm"
            variant={effectiveLowPower ? "secondary" : "ghost"}
            aria-pressed={effectiveLowPower}
            onClick={onToggleLowPower}
          >
            Lite 3D
          </Button>
        ) : null}
        {onToggleFullscreen ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={fullscreen ? "Exit full screen" : "Full screen"}
            onClick={onToggleFullscreen}
          >
            {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
            {fullscreen ? "Exit" : "Full screen"}
          </Button>
        ) : null}
        {effectiveLoadedCount < totalNodes ? (
          <span role="status" className="text-xs text-muted-foreground tabular-nums">
            Loading {effectiveLoadedCount}/{totalNodes} nodes…
          </span>
        ) : null}
        {backend === "Canvas" ? <span className="text-xs text-muted-foreground">Software 3D</span> : null}
        <p className="ml-auto hidden px-1 text-xs text-muted-foreground lg:block">
          Drag to orbit · Right-drag to pan · Scroll to zoom
        </p>
      </div>
      <div
        ref={host}
        className={`relative w-full overflow-hidden bg-[#060913] ${
          fullscreen ? "h-[calc(100dvh-13rem)] min-h-[420px]" : "h-[min(68vh,640px)] min-h-[380px]"
        }`}
        aria-label="Interactive 3D knowledge graph"
      >
        {showPopup ? (
          <div
            ref={popup}
            key={focus}
            className="invisible absolute top-0 left-0 z-10 w-56 max-w-[calc(100%-1rem)]"
            onKeyDown={(event) => {
              if (
                event.key === "Escape" &&
                !event.defaultPrevented &&
                event.currentTarget.contains(event.target as Node)
              ) {
                setDismissed(focus);
              }
            }}
          >
            <Card
              role="region"
              aria-label="Focused node details"
              className="gap-2 rounded-lg border-border/80 bg-popover p-3 text-popover-foreground shadow-lg"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="grid min-w-0 gap-1.5">
                  <Badge variant="secondary" className="capitalize">
                    {node.kind.replaceAll("_", " ")}
                  </Badge>
                  <h3 className="break-words text-sm leading-snug font-semibold">{node.name}</h3>
                </div>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Close node popup"
                  onClick={() => setDismissed(focus)}
                >
                  <XIcon />
                </Button>
              </div>
              {node.description ? (
                <p className="line-clamp-3 break-words text-xs text-muted-foreground">{node.description}</p>
              ) : null}
              {node.kind === "board_ticket" && (node.latestPendingFeedback || node.latestRevisionReason) ? (
                <div
                  className={
                    node.latestPendingFeedback
                      ? "rounded border border-orange-500/40 bg-orange-500/10 p-1.5 text-[11px] leading-4"
                      : "rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[11px] leading-4"
                  }
                >
                  <p
                    className={
                      node.latestPendingFeedback
                        ? "m-0 font-semibold text-orange-700 dark:text-orange-300"
                        : "m-0 font-semibold text-amber-700 dark:text-amber-300"
                    }
                  >
                    {node.latestPendingFeedback ? "Pending feedback" : "Decision reason"}
                  </p>
                  <p className="m-0 line-clamp-2 break-words text-foreground/90">
                    {node.latestPendingFeedback || node.latestRevisionReason}
                  </p>
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {node.ref ? `Revision ${node.ref.revision}` : `SDD-${node.ticketId}`}
                {node.kind === "board_ticket" && node.planVersion ? ` · v${node.planVersion}` : ""} ·{" "}
                {adjacentEdges(graph, focus).length} relationships
              </p>
              {actions}
            </Card>
          </div>
        ) : null}
        {inspector}
        {overlay}
      </div>
    </div>
  );
}
