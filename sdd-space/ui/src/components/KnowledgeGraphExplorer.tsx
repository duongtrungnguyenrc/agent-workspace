import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  HistoryIcon,
  Maximize2Icon,
  Minimize2Icon,
  NetworkIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  UnfoldHorizontalIcon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Badge as ToneBadge } from "./Badge";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api } from "@/lib/api";
import { buildBranchLifetime, type BranchLifetimeFilter } from "@/lib/branch-history";
import {
  buildEntityLifecycleSteps,
  pickDefaultPlaybackRoot,
  projectBranchAtStep,
  projectEntityBranchAtStep,
} from "@/lib/branch-playback";
import { eventLabel, eventSummary, eventTone } from "@/lib/events";
import { type ReviewClient, type SddRef, type SourceView } from "@/lib/sdd-review";
import { tone } from "@/lib/styles";
import type { BranchHistoryResponse, TicketListItem } from "@/types/kanban";
import { formatDate, formatStatus } from "@/lib/format";
import { Pin } from "./SddRunReview";
import {
  activeNode,
  adjacentEdges,
  detectLowPowerDevice,
  focusNode,
  followEdge,
  graphKey,
  isolateBranch,
  relatedWorkItems,
  rewindTrail,
  type KnowledgeGraph,
} from "./knowledge-graph-model";

const Viewport = lazy(() => import("./KnowledgeGraphViewport"));
const display = (value: string) => value.replaceAll("_", " ");

export function KnowledgeGraphExplorer({
  initial,
  full,
  client,
  tickets,
  focusRequest,
  filtered,
}: {
  initial: KnowledgeGraph;
  full: KnowledgeGraph;
  client: ReviewClient;
  tickets: readonly TicketListItem[];
  focusRequest?: { key: string };
  filtered: boolean;
}) {
  const [navigation, setNavigation] = useState<{
    initial: KnowledgeGraph;
    focusRequest?: { key: string };
    graph: KnowledgeGraph;
    edge?: string;
    scope?: { root: string; depth: number; graph: KnowledgeGraph };
  }>();
  const [sourceRef, setSourceRef] = useState<SddRef>();
  const [source, setSource] = useState<SourceView>();
  const [sourceError, setSourceError] = useState("");
  useEffect(() => {
    if (!sourceRef) return;
    const controller = new AbortController();
    setSource(undefined);
    setSourceError("");
    client
      .source(sourceRef, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setSource(result);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setSourceError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => controller.abort();
  }, [client, sourceRef]);
  const [unavailable, setUnavailable] = useState<string>();
  const [lowPower, setLowPower] = useState(() => detectLowPowerDevice());
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [showBranchHistory, setShowBranchHistory] = useState(false);
  const [branchHistory, setBranchHistory] = useState<BranchHistoryResponse>();
  const [branchHistoryLoading, setBranchHistoryLoading] = useState(false);
  const [branchHistoryError, setBranchHistoryError] = useState("");
  const [historyFilter, setHistoryFilter] = useState<BranchLifetimeFilter>("all");
  const [historyTicketId, setHistoryTicketId] = useState<number | null>(null);
  const [historyOrder, setHistoryOrder] = useState<"asc" | "desc">("asc");
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [expandedEventIds, setExpandedEventIds] = useState<Set<number>>(() => new Set());
  const [activeStepIndex, setActiveStepIndex] = useState<number | null>(null);
  const [playbackStep, setPlaybackStep] = useState<number | null>(null);
  const [playbackPlaying, setPlaybackPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<0.75 | 1 | 1.5 | 2>(1);
  const [pendingAutoPlay, setPendingAutoPlay] = useState(false);
  const currentNavigation =
    navigation?.initial === initial && navigation.focusRequest === focusRequest ? navigation : undefined;
  const baseGraph =
    currentNavigation?.graph ??
    (focusRequest
      ? focusNode(initial, focusRequest.key)
      : initial.nodes.size === 1
        ? focusNode(initial, [...initial.nodes.keys()][0])
        : initial);
  const scope = currentNavigation?.scope;
  const selectedEdge = currentNavigation?.edge;

  const branchTicketIdsKey = useMemo(() => {
    if (!scope) return "";
    return [...scope.graph.nodes.values()]
      .flatMap((node) => (node.ticketId !== undefined ? [node.ticketId] : []))
      .sort((a, b) => a - b)
      .join(",");
  }, [scope]);

  const branchTicketIds = useMemo(
    () => (branchTicketIdsKey ? branchTicketIdsKey.split(",").map(Number) : []),
    [branchTicketIdsKey],
  );

  const branchKnowledgeEntities = useMemo(() => {
    if (!scope) return [];
    return [...scope.graph.nodes.values()].filter((node) => node.ref !== undefined);
  }, [scope]);

  useEffect(() => {
    function handleFullscreenChange() {
      if (!document.fullscreenElement) setIsFullscreen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && isFullscreen && !event.defaultPrevented && !sourceRef && playbackStep === null) {
        setIsFullscreen(false);
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
      }
    }
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isFullscreen, sourceRef, playbackStep]);

  function toggleFullscreen() {
    if (isFullscreen) {
      setIsFullscreen(false);
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    } else {
      setIsFullscreen(true);
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  }

  useEffect(() => {
    const needsHistory = Boolean(
      scope && branchTicketIdsKey && (showBranchHistory || playbackStep !== null || pendingAutoPlay),
    );
    if (!needsHistory) {
      setBranchHistory(undefined);
      setBranchHistoryError("");
      setBranchHistoryLoading(false);
      return;
    }
    if (branchHistory && branchHistoryLoading === false) {
      const currentIds = branchTicketIdsKey.split(",").map(Number);
      const loadedIds = branchHistory.tickets.map((t) => t.id).sort((a, b) => a - b);
      if (loadedIds.length === currentIds.length && loadedIds.every((id, idx) => id === currentIds[idx])) {
        return;
      }
    }
    const controller = new AbortController();
    setBranchHistoryLoading(true);
    setBranchHistoryError("");
    const ids = branchTicketIdsKey.split(",").map(Number);
    api
      .ticketHistory(ids, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setBranchHistory(result);
          setActiveStepIndex(null);
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setBranchHistoryError(reason instanceof Error ? reason.message : String(reason));
          setPendingAutoPlay(false);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBranchHistoryLoading(false);
      });
    return () => controller.abort();
  }, [scope, showBranchHistory, playbackStep, pendingAutoPlay, branchTicketIdsKey]);

  const lifetime = useMemo(() => {
    if (!branchHistory) return null;
    return buildBranchLifetime(branchHistory, {
      filter: historyFilter,
      ticketId: historyTicketId,
      order: historyOrder,
      formatLabel: eventLabel,
      formatTone: eventTone,
      formatSummary: eventSummary,
    });
  }, [branchHistory, historyFilter, historyTicketId, historyOrder]);

  const chronologicalEntries = useMemo(() => {
    if (!branchHistory) return [];
    return buildBranchLifetime(branchHistory, {
      filter: "all",
      ticketId: null,
      order: "asc",
      formatLabel: eventLabel,
      formatTone: eventTone,
      formatSummary: eventSummary,
    }).entries;
  }, [branchHistory]);

  const isEntityBranch = Boolean(scope && !branchTicketIds.length);
  const entitySteps = useMemo(() => {
    if (!scope || !isEntityBranch) return [];
    return buildEntityLifecycleSteps(scope.graph, scope.root);
  }, [scope, isEntityBranch]);
  const totalPlaybackSteps = isEntityBranch ? entitySteps.length : chronologicalEntries.length;

  const playbackFrame = useMemo(() => {
    if (!scope || playbackStep === null) return null;
    if (isEntityBranch) {
      if (!entitySteps.length) return null;
      return projectEntityBranchAtStep(scope.graph, entitySteps, playbackStep);
    }
    if (!chronologicalEntries.length) return null;
    return projectBranchAtStep(scope.graph, chronologicalEntries, playbackStep, branchHistory?.tickets ?? []);
  }, [scope, playbackStep, isEntityBranch, entitySteps, chronologicalEntries, branchHistory?.tickets]);

  const playbackSignal = useMemo(() => {
    if (!playbackFrame) return undefined;
    if ("mode" in playbackFrame) {
      return {
        stepId: playbackFrame.activeStep.stepId,
        activeKey: playbackFrame.activeStep.nodeKey,
        label: `${playbackFrame.activeStep.nodeName} · ${playbackFrame.activeStep.label}`,
        tone: playbackFrame.eventTone,
        createdNow: playbackFrame.createdNow,
        parentKey: playbackFrame.parentKey,
      };
    }
    return {
      stepId: playbackFrame.activeEntry.id,
      activeKey: `board-ticket/${playbackFrame.activeEntry.ticketId}`,
      label: `SDD-${playbackFrame.activeEntry.ticketId} · ${playbackFrame.activeEntry.label}`,
      tone: playbackFrame.eventTone,
      createdNow: playbackFrame.createdNow,
      parentKey: playbackFrame.parentKey,
    };
  }, [playbackFrame]);

  const graph = playbackFrame ? playbackFrame.graph : baseGraph;
  const active = activeNode(graph);
  const current = graph.nodes.get(active);
  const neighbors = adjacentEdges(graph, active);
  const edge = selectedEdge ? graph.edges.get(selectedEdge) : undefined;
  const totalBranchTickets = branchTicketIds.length;

  useEffect(() => {
    if (active) setInspectorOpen(true);
  }, [active]);

  useEffect(() => {
    if (!pendingAutoPlay || !scope) return;
    if (isEntityBranch) {
      setPendingAutoPlay(false);
      if (entitySteps.length > 0) {
        setPlaybackStep(0);
        setPlaybackPlaying(true);
      }
      return;
    }
    if (branchHistoryLoading) return;
    if (chronologicalEntries.length > 0) {
      setPendingAutoPlay(false);
      setPlaybackStep(0);
      setPlaybackPlaying(true);
    } else if (branchHistory) {
      setPendingAutoPlay(false);
    }
  }, [pendingAutoPlay, scope, isEntityBranch, entitySteps.length, branchHistoryLoading, branchHistory, chronologicalEntries.length]);

  useEffect(() => {
    if (playbackStep === null) return;
    const currentStep = playbackStep;
    function handlePlaybackKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        exitPlayback();
      } else if (event.key === " ") {
        event.preventDefault();
        setPlaybackPlaying((playing) => {
          if (!playing && currentStep >= totalPlaybackSteps - 1) {
            setPlaybackStep(0);
          }
          return !playing;
        });
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setPlaybackPlaying(false);
        setPlaybackStep((step) => (step === null ? null : Math.max(0, step - 1)));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setPlaybackPlaying(false);
        setPlaybackStep((step) =>
          step === null ? null : Math.min(Math.max(0, totalPlaybackSteps - 1), step + 1),
        );
      }
    }
    window.addEventListener("keydown", handlePlaybackKey);
    return () => window.removeEventListener("keydown", handlePlaybackKey);
  }, [playbackStep, totalPlaybackSteps]);

  useEffect(() => {
    if (!playbackPlaying || playbackStep === null || !totalPlaybackSteps) return;
    if (playbackStep >= totalPlaybackSteps - 1) {
      setPlaybackPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setPlaybackStep((step) => {
        if (step === null) return null;
        return Math.min(totalPlaybackSteps - 1, step + 1);
      });
    }, Math.round(2200 / playbackSpeed));
    return () => window.clearTimeout(timer);
  }, [playbackPlaying, playbackStep, playbackSpeed, totalPlaybackSteps]);

  function startPlaybackFromOverview() {
    if (active && baseGraph.nodes.get(active)?.kind !== "board_ticket") {
      isolate(active, 1);
      setPendingAutoPlay(true);
      return;
    }
    const startKey = pickDefaultPlaybackRoot(baseGraph, active) ?? [...baseGraph.nodes.keys()][0];
    if (!startKey) return;
    const isTicket = baseGraph.nodes.get(startKey)?.kind === "board_ticket";
    isolate(startKey, isTicket ? Number.POSITIVE_INFINITY : 1);
    if (isTicket) setShowBranchHistory(true);
    setPendingAutoPlay(true);
  }

  function playFromNode(key: string) {
    const targetNode = full.nodes.get(key) ?? graph.nodes.get(key);
    const isTicket = targetNode?.kind === "board_ticket";
    if (scope && scope.graph.nodes.has(key)) {
      startPlayback();
      return;
    }
    isolate(key, isTicket ? Number.POSITIVE_INFINITY : 1);
    if (isTicket) setShowBranchHistory(true);
    setPendingAutoPlay(true);
  }

  function startPlayback() {
    if (!scope) return;
    if (isEntityBranch) {
      if (!entitySteps.length) return;
      setPlaybackStep(0);
      setPlaybackPlaying(true);
      return;
    }
    if (!showBranchHistory) setShowBranchHistory(true);
    if (!chronologicalEntries.length) {
      setPendingAutoPlay(true);
      return;
    }
    setPlaybackStep(0);
    setPlaybackPlaying(true);
  }

  function exitPlayback() {
    setPendingAutoPlay(false);
    setPlaybackPlaying(false);
    setPlaybackStep(null);
  }

  function navigate(nextGraph: KnowledgeGraph, nextEdge?: string) {
    setNavigation({ initial, focusRequest, graph: nextGraph, edge: nextEdge, scope });
  }

  function isolate(root: string, depth: number) {
    const branch = isolateBranch(full, root, depth);
    exitPlayback();
    setHistoryTicketId(null);
    setExpandedEventIds(new Set());
    setActiveStepIndex(null);
    setNavigation({ initial, focusRequest, graph: branch, scope: { root, depth, graph: branch } });
  }

  function toggleEventExpanded(eventId: number) {
    setExpandedEventIds((current) => {
      const next = new Set(current);
      if (next.has(eventId)) next.delete(eventId);
      else next.add(eventId);
      return next;
    });
  }

  function stepHistory(nextIndex: number) {
    if (!lifetime || nextIndex < 0 || nextIndex >= lifetime.entries.length) return;
    setActiveStepIndex(nextIndex);
    const entry = lifetime.entries[nextIndex];
    if (playbackStep !== null) {
      const targetIdx = chronologicalEntries.findIndex((item) => item.id === entry.id);
      if (targetIdx >= 0) {
        setPlaybackPlaying(false);
        setPlaybackStep(targetIdx);
        return;
      }
    }
    const key = `board-ticket/${entry.ticketId}`;
    if (graph.nodes.has(key)) focus(key);
  }

  const related = current ? relatedWorkItems(full, active) : [];
  const sources = new Map<string, SddRef>();
  for (const ref of current?.sources ?? []) sources.set(graphKey(ref), ref);
  for (const { edge } of adjacentEdges(full, active)) {
    for (const { snapshot } of edge.provenance) sources.set(graphKey(snapshot), snapshot);
  }
  const actions = current ? (
    <div className="flex flex-wrap gap-1.5">
      {current.ticketId !== undefined ? (
        <Button variant="outline" size="xs" asChild>
          <Link to="/tickets/$ticketId" params={{ ticketId: String(current.ticketId) }}>
            <ExternalLinkIcon /> Open SDD-{current.ticketId}
          </Link>
        </Button>
      ) : null}
      {related.length || sources.size ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="xs">
              <ExternalLinkIcon /> Open related <ChevronDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-[min(340px,90vw)]">
            {related.length ? <DropdownMenuLabel>Work Items</DropdownMenuLabel> : null}
            {related.map(({ node, distance }) => (
              <DropdownMenuItem key={graphKey(node.ref)} asChild>
                <Link
                  to="/sdd/runs"
                  search={{ item: node.ref.id, revision: node.ref.revision, hash: node.ref.contentHash }}
                  className="whitespace-normal"
                >
                  <span className="min-w-0 break-words">{node.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {distance ? `${distance} hop${distance === 1 ? "" : "s"}` : "Selected"}
                  </span>
                </Link>
              </DropdownMenuItem>
            ))}
            {sources.size ? <DropdownMenuLabel>Source snapshots</DropdownMenuLabel> : null}
            {[...sources.values()].map((ref, index) => (
              <DropdownMenuItem key={graphKey(ref)} onSelect={() => setSourceRef(ref)}>
                Source {index + 1} · Revision {ref.revision}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {playbackStep === null ? (
        <Button variant="default" size="xs" onClick={() => playFromNode(active)}>
          <PlayIcon /> Play lifecycle
        </Button>
      ) : null}
      <Button
        variant="outline"
        size="xs"
        onClick={() => isolate(active, current.kind === "board_ticket" ? Number.POSITIVE_INFINITY : 1)}
      >
        <UnfoldHorizontalIcon /> Isolate branch
      </Button>
    </div>
  ) : null;
  const snapshot = source?.snapshot;
  const linkedTickets = snapshot
    ? tickets.filter(
        (ticket) =>
          (snapshot.provider &&
            snapshot.externalKey &&
            ticket.source_type === snapshot.provider &&
            ticket.source_id === snapshot.externalKey) ||
          (ticket.source_url && ticket.source_url === snapshot.locator),
      )
    : [];
  const externalUrl = snapshot && /^https?:\/\//i.test(snapshot.locator) ? snapshot.locator : undefined;

  function focus(key: string) {
    if (playbackStep !== null) {
      if (isEntityBranch) {
        const targetIdx = entitySteps.findIndex((item) => item.nodeKey === key);
        if (targetIdx >= 0) {
          setPlaybackPlaying(false);
          setPlaybackStep(targetIdx);
          return;
        }
      } else if (key.startsWith("board-ticket/")) {
        const targetId = Number(key.slice("board-ticket/".length));
        if (Number.isInteger(targetId)) {
          let targetIdx = -1;
          for (let i = Math.min(playbackStep, chronologicalEntries.length - 1); i >= 0; i -= 1) {
            if (chronologicalEntries[i].ticketId === targetId) {
              targetIdx = i;
              break;
            }
          }
          if (targetIdx < 0) {
            targetIdx = chronologicalEntries.findIndex((item) => item.ticketId === targetId);
          }
          if (targetIdx >= 0) {
            setPlaybackPlaying(false);
            setPlaybackStep(targetIdx);
            return;
          }
        }
      }
    }
    navigate(focusNode(graph, key));
  }
  function follow(key: string) {
    navigate(followEdge(graph, key), key);
  }
  function rewind(index: number) {
    navigate(rewindTrail(graph, index));
  }
  function selectEdge(key?: string) {
    navigate(graph, key);
  }

  return (
    <Card
      data-fullscreen={isFullscreen ? "true" : "false"}
      className={
        isFullscreen
          ? "fixed inset-0 z-50 grid h-dvh w-dvw min-w-0 content-start gap-3 overflow-auto rounded-none border-0 bg-background p-4"
          : "grid min-w-0 gap-3 p-4"
      }
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold">
            <NetworkIcon className="size-4" /> Knowledge graph
          </h2>
          <p className="break-words text-xs text-muted-foreground">
            {scope ? "Isolated branch" : filtered ? "Filtered graph" : "Project overview"} · {graph.nodes.size} nodes ·{" "}
            {graph.edges.size} relationships
          </p>
          <p className="text-xs text-muted-foreground">
            {[...graph.nodes.values()].filter((node) => node.kind === "board_ticket").length} Board tickets ·{" "}
            {[...graph.nodes.values()].filter((node) => node.kind !== "board_ticket").length} knowledge entities
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {baseGraph.nodes.size > 0 ? (
            <select
              aria-label="Jump to node"
              className="h-8 max-w-56 rounded-md border bg-background px-2 text-xs text-foreground"
              value={active && baseGraph.nodes.has(active) ? active : ""}
              onChange={(event) => {
                const value = event.target.value;
                if (value) focus(value);
              }}
            >
              <option value="">Jump to node…</option>
              {[...baseGraph.nodes].map(([key, node]) => (
                <option key={key} value={key}>
                  {node.ticketId !== undefined ? `SDD-${node.ticketId} · ` : ""}
                  {node.name}
                  {node.kind === "board_ticket" && node.pendingFeedbackCount
                    ? ` (${node.pendingFeedbackCount} feedback)`
                    : node.kind === "board_ticket" && node.planVersion && node.planVersion > 1
                      ? ` (v${node.planVersion})`
                      : ""}
                </option>
              ))}
            </select>
          ) : null}
          {!scope ? (
            <Button
              size="sm"
              variant="default"
              disabled={baseGraph.nodes.size === 0}
              title={
                baseGraph.nodes.size > 0
                  ? "Isolate the active node or largest ticket branch and replay its lifecycle"
                  : "No nodes available in the current graph"
              }
              onClick={startPlaybackFromOverview}
            >
              <PlayIcon /> Play lifecycle
            </Button>
          ) : null}
          {unavailable ? (
            <Button size="sm" variant="default" onClick={() => setUnavailable(undefined)}>
              Retry 3D
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={toggleFullscreen} aria-pressed={isFullscreen}>
            {isFullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
            {isFullscreen ? "Exit full screen" : "Full screen"}
          </Button>
        </div>
      </header>
      {scope ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2 text-sm">
          <span className="min-w-0 break-words font-medium">{full.nodes.get(scope.root)?.name}</span>
          <Select value={String(scope.depth)} onValueChange={(value) => isolate(scope.root, Number(value))}>
            <SelectTrigger size="sm" aria-label="Branch depth">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1">1 hop</SelectItem>
              <SelectItem value="2">2 hops</SelectItem>
              <SelectItem value="3">3 hops</SelectItem>
              <SelectItem value="Infinity">All connected</SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant={playbackStep !== null ? "default" : "outline"}
            size="sm"
            disabled={playbackStep === null && scope.graph.nodes.size === 0}
            onClick={playbackStep !== null ? exitPlayback : startPlayback}
          >
            {playbackStep !== null ? <XIcon /> : <PlayIcon />}
            {playbackStep !== null ? "Exit playback" : "Play lifecycle"}
          </Button>
          <Button
            variant={showBranchHistory ? "default" : "outline"}
            size="sm"
            aria-pressed={showBranchHistory}
            onClick={() => setShowBranchHistory((open) => !open)}
          >
            <HistoryIcon /> Branch history
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              exitPlayback();
              setShowBranchHistory(false);
              setHistoryExpanded(false);
              setExpandedEventIds(new Set());
              setHistoryTicketId(null);
              setActiveStepIndex(null);
              setNavigation(undefined);
            }}
          >
            Restore graph
          </Button>
        </div>
      ) : null}
      {unavailable ? (
        <p role="status" className="text-sm text-muted-foreground">
          {unavailable}
        </p>
      ) : null}
      {graph.nodes.size === 0 && !playbackFrame ? (
        <p className="rounded-lg border bg-muted/30 p-6 text-sm text-muted-foreground">
          {filtered ? "No graph nodes match these filters." : "This project has no visible knowledge yet."}
        </p>
      ) : (
        <div className="grid min-w-0 content-start gap-2">
          <Suspense
            fallback={
              <div className="grid min-h-[380px] place-items-center rounded-lg bg-muted text-sm text-muted-foreground">
                Loading 3D view…
              </div>
            }
          >
            <Viewport
              graph={graph}
              selectedEdge={selectedEdge}
              playback={playbackSignal}
              fitScope={scope?.graph ?? initial}
              actions={actions}
              fullscreen={isFullscreen}
              lowPower={lowPower}
              onToggleLowPower={() => setLowPower((value) => !value)}
              onToggleFullscreen={toggleFullscreen}
              onNode={focus}
              onEdge={selectEdge}
              onUnavailable={(reason) => setUnavailable(reason)}
              inspector={
                current ? (
                  inspectorOpen ? (
                    <aside
                      aria-label="Selected knowledge and relationships"
                      onPointerDown={(event) => event.stopPropagation()}
                      onWheel={(event) => event.stopPropagation()}
                      className={`absolute top-3 right-3 z-20 flex w-[min(300px,calc(100%-1.5rem))] flex-col gap-2.5 overflow-hidden rounded-lg border border-border/80 bg-popover/90 p-3 text-popover-foreground shadow-xl backdrop-blur-md ${
                        playbackFrame ? "max-h-[calc(100%-12.5rem)]" : "max-h-[calc(100%-1.5rem)]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="grid min-w-0 gap-1">
                          <Badge variant="secondary" className="w-fit capitalize">
                            {display(current.kind)}
                          </Badge>
                          <h3 className="break-words text-sm leading-snug font-semibold">{current.name}</h3>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Collapse inspector"
                          onClick={() => setInspectorOpen(false)}
                        >
                          <XIcon />
                        </Button>
                      </div>
                      {current.ref ? (
                        <Pin value={current.ref} />
                      ) : (
                        <div className="grid gap-1.5">
                          <p className="text-xs text-muted-foreground">
                            SDD-{current.ticketId}
                            {current.status ? ` · ${formatStatus(current.status)}` : ""}
                            {current.planVersion ? ` · v${current.planVersion}` : ""}
                          </p>
                          {current.pendingFeedbackCount ? (
                            <div className="grid gap-1 rounded-md border border-orange-500/40 bg-orange-500/10 p-2 text-xs">
                              <span className="font-semibold text-orange-700 dark:text-orange-300">
                                Pending feedback · {current.pendingFeedbackCount}
                              </span>
                              {current.latestPendingFeedback ? (
                                <p className="m-0 break-words text-foreground/90">{current.latestPendingFeedback}</p>
                              ) : null}
                            </div>
                          ) : null}
                          {current.latestRevisionReason ? (
                            <div className="grid gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                              <span className="font-semibold text-amber-700 dark:text-amber-300">
                                Latest decision reason
                              </span>
                              <p className="m-0 break-words text-foreground/90">{current.latestRevisionReason}</p>
                            </div>
                          ) : null}
                        </div>
                      )}
                      {actions}
                      <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                        Connected knowledge ({neighbors.length})
                      </h4>
                      <div className="grid min-h-0 flex-1 gap-1.5 overflow-auto pr-0.5">
                        {neighbors.map(({ key, edge, neighbor, incoming }) => (
                          <div
                            key={key}
                            className={`grid gap-1 rounded-md border bg-background/75 p-2 ${
                              selectedEdge === key ? "border-primary" : "border-border/70"
                            }`}
                          >
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-auto min-w-0 justify-start px-1 text-left whitespace-normal"
                              onClick={() => follow(key)}
                            >
                              {incoming ? (
                                <ArrowDownLeftIcon className="size-4 shrink-0 text-muted-foreground" />
                              ) : (
                                <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground" />
                              )}
                              <span className="min-w-0 break-words">{graph.nodes.get(neighbor)?.name}</span>
                              <ChevronRightIcon className="ml-auto size-3 shrink-0" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-auto justify-start px-1 text-left whitespace-normal capitalize text-muted-foreground"
                              onClick={() => selectEdge(key)}
                            >
                              {incoming ? "Incoming" : "Outgoing"} · {display(edge.predicate)} · {edge.epistemicStatus}
                            </Button>
                          </div>
                        ))}
                        {!neighbors.length ? (
                          <p className="text-xs text-muted-foreground">No visible relationships.</p>
                        ) : null}
                      </div>
                    </aside>
                  ) : (
                    <div
                      className="absolute top-3 right-3 z-20"
                      onPointerDown={(event) => event.stopPropagation()}
                      onWheel={(event) => event.stopPropagation()}
                    >
                      <Button
                        size="xs"
                        variant="secondary"
                        className="border border-border/80 bg-popover/90 shadow-lg backdrop-blur-md"
                        onClick={() => setInspectorOpen(true)}
                      >
                        Connected ({neighbors.length})
                      </Button>
                    </div>
                  )
                ) : null
              }
              overlay={
                  pendingAutoPlay && branchHistoryLoading ? (
                    <div
                      role="status"
                      className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-full border border-border/80 bg-popover/95 px-3 py-1.5 text-xs font-medium text-popover-foreground shadow-lg backdrop-blur-md"
                    >
                      Loading branch lifecycle…
                    </div>
                  ) : playbackFrame ? (
                    <section
                      aria-label="Cinematic playback"
                      className="absolute inset-x-3 bottom-3 z-20 grid max-h-44 gap-1.5 overflow-auto rounded-lg border border-border/80 bg-popover/95 p-2.5 text-popover-foreground shadow-xl backdrop-blur-md"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <ToneBadge tone="sky">
                          Step {playbackFrame.stepIndex + 1} / {playbackFrame.totalSteps}
                        </ToneBadge>
                        {"mode" in playbackFrame ? (
                          <>
                            <ToneBadge tone="neutral">
                              Visible nodes: {playbackFrame.visibleNodeCount} / {playbackFrame.totalSteps}
                            </ToneBadge>
                            <ToneBadge tone={playbackFrame.eventTone === "orange" ? "orange" : playbackFrame.eventTone === "amber" ? "amber" : playbackFrame.eventTone === "violet" ? "violet" : playbackFrame.eventTone === "emerald" ? "emerald" : "sky"}>
                              {playbackFrame.activeStep.nodeKind.replaceAll("_", " ")}
                            </ToneBadge>
                            <span className="min-w-0 truncate font-semibold">
                              {playbackFrame.activeStep.nodeName}
                            </span>
                            {playbackFrame.activeStep.predicate ? (
                              <ToneBadge tone={playbackFrame.activeStep.epistemicStatus === "inferred" ? "orange" : "neutral"}>
                                {playbackFrame.activeStep.predicate.replaceAll("_", " ")}
                                {playbackFrame.activeStep.epistemicStatus
                                  ? ` · ${playbackFrame.activeStep.epistemicStatus}`
                                  : ""}
                              </ToneBadge>
                            ) : null}
                            {playbackFrame.activeStep.revision !== null ? (
                              <span className="ml-auto text-muted-foreground tabular-nums">
                                rev {playbackFrame.activeStep.revision}
                              </span>
                            ) : null}
                          </>
                        ) : (
                          <>
                            <ToneBadge tone="neutral">
                              Visible nodes: {playbackFrame.visibleTicketCount} / {totalBranchTickets}
                            </ToneBadge>
                            <span className="font-mono font-semibold text-primary">
                              SDD-{playbackFrame.activeEntry.ticketId}
                            </span>
                            <span className="min-w-0 truncate font-semibold">
                              {playbackFrame.activeEntry.label}
                            </span>
                            {playbackFrame.activeEntry.versionNumber !== null ? (
                              <ToneBadge tone={playbackFrame.activeEntry.versionNumber > 1 ? "amber" : "neutral"}>
                                v{playbackFrame.activeEntry.versionNumber}
                              </ToneBadge>
                            ) : null}
                            {playbackFrame.createdNow ? <ToneBadge tone="emerald">New node</ToneBadge> : null}
                            <span className="ml-auto text-muted-foreground tabular-nums">
                              {playbackFrame.activeEntry.actor} · {formatDate(playbackFrame.activeEntry.createdAt)}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={playbackFrame.stepIndex <= 0}
                          onClick={() => {
                            setPlaybackPlaying(false);
                            setPlaybackStep(Math.max(0, playbackFrame.stepIndex - 1));
                          }}
                        >
                          <ChevronLeftIcon /> Prev
                        </Button>
                        {playbackFrame.stepIndex >= playbackFrame.totalSteps - 1 && !playbackPlaying ? (
                          <Button
                            size="xs"
                            variant="default"
                            onClick={() => {
                              setPlaybackStep(0);
                              setPlaybackPlaying(true);
                            }}
                          >
                            <RotateCcwIcon /> Replay
                          </Button>
                        ) : (
                          <Button
                            size="xs"
                            variant="default"
                            onClick={() => setPlaybackPlaying((playing) => !playing)}
                          >
                            {playbackPlaying ? <PauseIcon /> : <PlayIcon />}
                            {playbackPlaying ? "Pause" : "Play"}
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={playbackFrame.stepIndex >= playbackFrame.totalSteps - 1}
                          onClick={() => {
                            setPlaybackPlaying(false);
                            setPlaybackStep(
                              Math.min(playbackFrame.totalSteps - 1, playbackFrame.stepIndex + 1),
                            );
                          }}
                        >
                          Next <ChevronRightIcon />
                        </Button>
                        <input
                          type="range"
                          aria-label="Playback timeline"
                          className="mx-1 min-w-24 flex-1 accent-primary"
                          min={0}
                          max={Math.max(0, playbackFrame.totalSteps - 1)}
                          value={playbackFrame.stepIndex}
                          onChange={(event) => {
                            setPlaybackPlaying(false);
                            setPlaybackStep(Number(event.target.value));
                          }}
                        />
                        <div className="flex items-center gap-1">
                          {([0.75, 1, 1.5, 2] as const).map((speed) => (
                            <Button
                              key={speed}
                              size="xs"
                              variant={playbackSpeed === speed ? "secondary" : "ghost"}
                              onClick={() => setPlaybackSpeed(speed)}
                            >
                              {speed}x
                            </Button>
                          ))}
                        </div>
                        <Button size="xs" variant="outline" onClick={exitPlayback}>
                          Exit playback
                        </Button>
                      </div>

                      {"mode" in playbackFrame ? (
                        playbackFrame.activeStep.description ? (
                          <p className="m-0 line-clamp-2 text-xs text-muted-foreground">
                            {playbackFrame.activeStep.description}
                          </p>
                        ) : null
                      ) : (
                        <>
                          <p className="m-0 truncate text-xs text-muted-foreground">
                            {playbackFrame.activeEntry.ticketTitle}
                            {playbackFrame.activeEntry.summary ? ` — ${playbackFrame.activeEntry.summary}` : ""}
                          </p>

                          {playbackFrame.activeEntry.versionReasons.length ? (
                            <div className="grid gap-1">
                              {playbackFrame.activeEntry.versionReasons.map((reason, idx) => (
                                <blockquote
                                  key={idx}
                                  className="m-0 flex flex-wrap items-baseline gap-1.5 rounded-r border-l-2 border-amber-400 bg-amber-500/10 px-2 py-1 text-xs"
                                >
                                  <ToneBadge tone={reason.tone}>{reason.label}</ToneBadge>
                                  <span className="text-foreground/90">{reason.text}</span>
                                </blockquote>
                              ))}
                            </div>
                          ) : null}

                          {playbackFrame.diff ? (
                            <div className="grid max-h-24 gap-0.5 overflow-auto rounded border bg-background/90 p-1.5 font-mono text-[11px]">
                              <div className="mb-0.5 text-[10px] font-sans font-semibold uppercase tracking-wide text-muted-foreground">
                                {playbackFrame.diffKind?.replaceAll("_", " ")} changes
                              </div>
                              {playbackFrame.diff.removed.map((line, idx) => (
                                <div key={`r-${idx}`} className="truncate text-rose-600 dark:text-rose-400">
                                  - {line}
                                </div>
                              ))}
                              {playbackFrame.diff.added.map((line, idx) => (
                                <div key={`a-${idx}`} className="truncate text-emerald-600 dark:text-emerald-400">
                                  + {line}
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </>
                      )}
                    </section>
                  ) : null
                }
              />
            </Suspense>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>
                <i className="mr-1 inline-block size-2 rounded-full bg-blue-400" />
                Requirement
              </span>
              <span>
                <i className="mr-1 inline-block size-2 rounded-full bg-purple-400" />
                Decision
              </span>
              <span>
                <i className="mr-1 inline-block size-2 rounded-full bg-teal-400" />
                Module / Component
              </span>
              <span>
                <i className="mr-1 inline-block size-2 rounded-full bg-amber-400" />
                Invariant
              </span>
              <span>
                <i className="mr-1 inline-block size-2 rounded-full bg-emerald-400" /> Board ticket
              </span>
              <span>
                <i className="mr-1 inline-block size-2 rounded-full bg-emerald-400 ring-2 ring-amber-400" /> Revised
              </span>
              <span>
                <i className="mr-1 inline-block size-2 rounded-full bg-emerald-400 ring-2 ring-orange-400" /> Pending
                feedback
              </span>
              <span>Dashed line · Inferred</span>
              <span className="text-amber-600 dark:text-amber-300">Gold line · Explored path</span>
            </div>
        </div>
      )}
      {scope && showBranchHistory ? (
        <section
          aria-label="Branch lifetime history"
          data-expanded={historyExpanded ? "true" : "false"}
          className="grid min-w-0 gap-3 rounded-lg border bg-background p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <HistoryIcon className="size-4" /> Branch lifetime history
              </h3>
              <p className="text-xs text-muted-foreground">
                Chronological arrangement lifetime for {branchTicketIds.length} ticket
                {branchTicketIds.length === 1 ? "" : "s"} in the isolated branch
                {lifetime?.summary.startAt && lifetime.summary.endAt
                  ? ` · ${formatDate(lifetime.summary.startAt)} → ${formatDate(lifetime.summary.endAt)}`
                  : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="outline"
                size="xs"
                aria-expanded={historyExpanded}
                onClick={() => setHistoryExpanded((expanded) => !expanded)}
              >
                {historyExpanded ? <Minimize2Icon /> : <Maximize2Icon />}
                {historyExpanded ? "Compact history" : "Expand history"}
              </Button>
              <Button variant="ghost" size="xs" onClick={() => setShowBranchHistory(false)}>
                Close
              </Button>
            </div>
          </div>

          {!branchTicketIds.length ? (
            <div className="grid gap-2 text-sm text-muted-foreground">
              <p className="m-0">No Board tickets are in this isolated branch.</p>
              {branchKnowledgeEntities.length ? (
                <ul className="m-0 grid list-none gap-1 p-0 text-xs">
                  {branchKnowledgeEntities.map((entity) => (
                    <li key={graphKey(entity.ref!)} className="flex flex-wrap items-center gap-2 rounded border p-2">
                      <span className="font-medium text-foreground">{entity.name}</span>
                      <Badge variant="outline" className="capitalize">
                        {display(entity.kind)}
                      </Badge>
                      <span className="ml-auto font-mono">rev {entity.ref!.revision}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : branchHistoryLoading ? (
            <p role="status" className="m-0 text-sm text-muted-foreground">
              Loading branch history…
            </p>
          ) : branchHistoryError ? (
            <p role="alert" className="m-0 text-sm text-destructive">
              {branchHistoryError}
            </p>
          ) : lifetime ? (
            <>
              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-md border bg-muted/30 p-2">
                  <div className="text-muted-foreground">Tickets</div>
                  <div className="text-base font-semibold tabular-nums">{lifetime.summary.ticketCount}</div>
                </div>
                <div className="rounded-md border bg-muted/30 p-2">
                  <div className="text-muted-foreground">Events</div>
                  <div className="text-base font-semibold tabular-nums">{lifetime.summary.totalEvents}</div>
                </div>
                <div className="rounded-md border bg-muted/30 p-2">
                  <div className="text-muted-foreground">Plan versions</div>
                  <div className="text-base font-semibold tabular-nums">{lifetime.summary.versionCount}</div>
                </div>
                <div className="rounded-md border bg-muted/30 p-2">
                  <div className="text-muted-foreground">Decision reasons</div>
                  <div className="text-base font-semibold tabular-nums">{lifetime.summary.decisionReasonsCount}</div>
                </div>
                <div className="rounded-md border bg-muted/30 p-2">
                  <div className="text-muted-foreground">Approvals / Rework</div>
                  <div className="text-base font-semibold tabular-nums">
                    {lifetime.summary.approvalCount} / {lifetime.summary.reworkCount}
                  </div>
                </div>
                <div className="rounded-md border bg-orange-500/10 p-2">
                  <div className="text-orange-700 dark:text-orange-300">Pending feedback</div>
                  <div className="text-base font-semibold tabular-nums text-orange-700 dark:text-orange-300">
                    {lifetime.summary.pendingFeedbackCount}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div role="group" aria-label="Filter history events" className="flex flex-wrap gap-1">
                  {(
                    [
                      ["all", "All"],
                      ["decisions", "Decisions"],
                      ["versions", "Versions"],
                      ["feedback", "Feedback"],
                      ["delivery", "Delivery"],
                    ] as const
                  ).map(([value, label]) => (
                    <Button
                      key={value}
                      size="xs"
                      variant={historyFilter === value ? "default" : "outline"}
                      aria-pressed={historyFilter === value}
                      onClick={() => {
                        setHistoryFilter(value);
                        setActiveStepIndex(null);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setHistoryOrder((order) => (order === "asc" ? "desc" : "asc"));
                    setActiveStepIndex(null);
                  }}
                >
                  {historyOrder === "asc" ? "Oldest first" : "Newest first"}
                </Button>
                {lifetime.entries.length ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const allExpanded = lifetime.entries.every((entry) => expandedEventIds.has(entry.id));
                      setExpandedEventIds(
                        allExpanded ? new Set() : new Set(lifetime.entries.map((entry) => entry.id)),
                      );
                    }}
                  >
                    {lifetime.entries.every((entry) => expandedEventIds.has(entry.id)) ? "Collapse all" : "Expand all"}
                  </Button>
                ) : null}
                {lifetime.entries.length ? (
                  <div role="group" aria-label="Step through history" className="ml-auto flex items-center gap-1">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={activeStepIndex === null || activeStepIndex <= 0}
                      onClick={() => stepHistory((activeStepIndex ?? 1) - 1)}
                    >
                      <ChevronLeftIcon /> Prev
                    </Button>
                    <span className="px-1.5 text-xs text-muted-foreground tabular-nums">
                      {activeStepIndex === null ? `0 / ${lifetime.entries.length}` : `${activeStepIndex + 1} / ${lifetime.entries.length}`}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={activeStepIndex !== null && activeStepIndex >= lifetime.entries.length - 1}
                      onClick={() => stepHistory(activeStepIndex === null ? 0 : activeStepIndex + 1)}
                    >
                      Next <ChevronRightIcon />
                    </Button>
                  </div>
                ) : null}
              </div>

              {lifetime.tickets.length > 1 ? (
                <div className="flex flex-wrap gap-1">
                  <Button
                    size="xs"
                    variant={historyTicketId === null ? "secondary" : "ghost"}
                    onClick={() => {
                      setHistoryTicketId(null);
                      setActiveStepIndex(null);
                    }}
                  >
                    All tickets
                  </Button>
                  {lifetime.tickets.map((ticket) => (
                    <Button
                      key={ticket.id}
                      size="xs"
                      variant={historyTicketId === ticket.id ? "secondary" : "ghost"}
                      onClick={() => {
                        setHistoryTicketId(ticket.id);
                        setActiveStepIndex(null);
                      }}
                    >
                      SDD-{ticket.id}
                    </Button>
                  ))}
                </div>
              ) : null}

              {lifetime.entries.length ? (
                <ol
                  className={`m-0 grid list-none gap-2 p-0 pr-1 ${
                    historyExpanded ? "" : "max-h-[360px] overflow-auto"
                  }`}
                >
                  {lifetime.entries.map((entry, index) => {
                    const isActiveStep = playbackFrame && !("mode" in playbackFrame)
                      ? playbackFrame.activeEntry.id === entry.id
                      : activeStepIndex === index;
                    const isExpanded = expandedEventIds.has(entry.id);
                    const detailEntries = Object.entries(entry.payload).filter(
                      ([, value]) => value !== null && value !== undefined && value !== "",
                    );
                    return (
                      <li
                        key={entry.id}
                        className={`relative grid grid-cols-[12px_minmax(0,1fr)] gap-3 rounded-lg border p-2.5 text-xs ${
                          isActiveStep ? "border-primary bg-primary/5 ring-1 ring-primary/40" : "bg-card"
                        }`}
                      >
                        <span
                          className={`mt-1 size-2.5 rounded-full ${tone(entry.tone).fill}`}
                          aria-hidden="true"
                        />
                        <div className="grid min-w-0 gap-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-muted-foreground tabular-nums">#{index + 1}</span>
                            <button
                              type="button"
                              className="rounded border px-1.5 py-0.5 font-mono font-semibold text-primary hover:bg-accent"
                              onClick={() => stepHistory(index)}
                              title={entry.ticketTitle}
                            >
                              SDD-{entry.ticketId}
                            </button>
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              aria-label={isExpanded ? "Collapse event details" : "Expand event details"}
                              className="flex min-w-0 items-center gap-1 text-left font-semibold text-foreground hover:underline"
                              onClick={() => toggleEventExpanded(entry.id)}
                            >
                              {isExpanded ? (
                                <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                              ) : (
                                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                              )}
                              <span className="break-words">{entry.label}</span>
                            </button>
                            {entry.versionNumber !== null ? (
                              <ToneBadge tone={entry.versionNumber > 1 ? "amber" : "neutral"}>
                                v{entry.versionNumber}
                              </ToneBadge>
                            ) : null}
                            {entry.isPendingFeedback ? <ToneBadge tone="orange">Pending</ToneBadge> : null}
                            {entry.addressedInVersion !== null ? (
                              <ToneBadge tone="emerald">Addressed in v{entry.addressedInVersion}</ToneBadge>
                            ) : null}
                            <span className="ml-auto text-muted-foreground tabular-nums">
                              {entry.actor} · {formatDate(entry.createdAt)}
                            </span>
                          </div>
                          <p className="m-0 break-words text-muted-foreground">{entry.ticketTitle}</p>
                          {entry.summary ? (
                            <p className="m-0 break-words text-foreground/90">{entry.summary}</p>
                          ) : null}
                          {entry.versionReasons.length ? (
                            <div className="mt-1 grid gap-1">
                              {entry.versionReasons.map((reason, reasonIndex) => (
                                <blockquote
                                  key={`${entry.id}-${reasonIndex}`}
                                  className="m-0 flex flex-wrap items-baseline gap-1.5 rounded-r border-l-2 border-amber-400 bg-amber-500/10 px-2 py-1"
                                >
                                  <ToneBadge tone={reason.tone}>{reason.label}</ToneBadge>
                                  <span className="text-foreground/90">{reason.text}</span>
                                </blockquote>
                              ))}
                            </div>
                          ) : null}
                          {isExpanded ? (
                            <div
                              aria-label="Event details"
                              className="mt-2 grid gap-2 rounded-md border bg-muted/30 p-2.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                <span className="font-mono">
                                  event #{entry.id} · {entry.type}
                                </span>
                                <Link
                                  to="/tickets/$ticketId"
                                  params={{ ticketId: String(entry.ticketId) }}
                                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                                >
                                  Open SDD-{entry.ticketId} <ExternalLinkIcon className="size-3" />
                                </Link>
                              </div>
                              {entry.versionSnapshots.length ? (
                                <div className="grid gap-1.5">
                                  {entry.versionSnapshots.map((snapshot) => (
                                    <div key={snapshot.id} className="grid gap-1 rounded border bg-background p-2">
                                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                        <span className="font-semibold capitalize text-foreground">
                                          {snapshot.kind.replaceAll("_", " ")} (v{entry.versionNumber})
                                        </span>
                                        <span className="font-mono">revision #{snapshot.id}</span>
                                      </div>
                                      <pre className="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-foreground/90">
                                        {snapshot.content}
                                      </pre>
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                              {detailEntries.length ? (
                                <dl className="m-0 grid gap-1 rounded border bg-background p-2">
                                  {detailEntries.map(([key, value]) => (
                                    <div
                                      key={key}
                                      className="grid grid-cols-[120px_minmax(0,1fr)] gap-2 text-[11px] max-sm:grid-cols-1 max-sm:gap-0.5"
                                    >
                                      <dt className="font-mono text-muted-foreground">{key}</dt>
                                      <dd className="m-0 whitespace-pre-wrap break-words text-foreground/90">
                                        {typeof value === "string" ? value : JSON.stringify(value)}
                                      </dd>
                                    </div>
                                  ))}
                                </dl>
                              ) : (
                                <p className="m-0 text-[11px] text-muted-foreground">No extra event payload.</p>
                              )}
                            </div>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="m-0 text-sm text-muted-foreground">No history events match these filters.</p>
              )}
            </>
          ) : null}
        </section>
      ) : null}
      {graph.trail.length ? (
        <section aria-label="Exploration trail" className="grid min-w-0 gap-2 rounded-lg border p-3">
          <h3 className="text-sm font-semibold">Exploration trail</h3>
          <ol className="flex flex-wrap items-center gap-1.5">
            {graph.trail.map((step, index) => {
              const relation = step.edge ? graph.edges.get(step.edge) : undefined;
              const incoming = relation && graphKey(relation.object) === graph.trail[index - 1]?.node;
              return (
                <li key={index} className="flex max-w-full flex-wrap items-center gap-1.5">
                  {relation ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="text-muted-foreground"
                      onClick={() => selectEdge(step.edge)}
                    >
                      {incoming ? "←" : "→"} {display(relation.predicate)} {incoming ? "←" : "→"}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant={index === graph.trail.length - 1 ? "secondary" : "outline"}
                    className="h-auto whitespace-normal break-words text-xs"
                    onClick={() => rewind(index)}
                  >
                    {graph.nodes.get(step.node)?.name}
                  </Button>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
      {edge ? (
        <section aria-label="Relationship details" className="grid min-w-0 gap-2 rounded-lg border p-3 text-sm">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Relationship details</h3>
            {selectedEdge && neighbors.some(({ key }) => key === selectedEdge) ? (
              <Button size="sm" variant="outline" className="ml-auto" onClick={() => follow(selectedEdge)}>
                Follow relationship
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => selectEdge(undefined)}>
              Close details
            </Button>
          </div>
          <p className="break-words font-medium">
            {graph.nodes.get(graphKey(edge.subject))?.name} → {display(edge.predicate)} →{" "}
            {graph.nodes.get(graphKey(edge.object))?.name}
          </p>
          {edge.ref ? (
            <>
              <p className="capitalize text-muted-foreground">
                {edge.truthDomain} · {edge.epistemicStatus} · {edge.lifecycle} · {edge.freshness} ·{" "}
                {display(edge.origin)}
              </p>
              <Pin value={edge.ref} />
              {edge.scope.length ? <p>Scope {edge.scope.join(", ")}</p> : null}
            </>
          ) : (
            <p className="text-muted-foreground">Recorded parent relationship in the Ticket Board</p>
          )}
          {edge.provenance.map(({ snapshot, locator }, index) => (
            <div key={index} className="grid gap-1 rounded border p-2">
              <p className="break-all text-muted-foreground">{locator}</p>
              <Pin value={snapshot} />
            </div>
          ))}
        </section>
      ) : null}
      <Sheet
        open={!!sourceRef}
        onOpenChange={(open) => {
          if (!open) setSourceRef(undefined);
        }}
      >
        <SheetContent className="overflow-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{snapshot?.title ?? "Source snapshot"}</SheetTitle>
            <SheetDescription>{snapshot?.locator ?? "Referenced knowledge source"}</SheetDescription>
          </SheetHeader>
          <div className="grid gap-3 px-4 pb-4">
            {sourceError ? (
              <p role="alert" className="text-sm text-destructive">
                {sourceError}
              </p>
            ) : null}
            {!source && !sourceError ? <p role="status">Loading source…</p> : null}
            {source ? (
              <>
                <Pin value={source.snapshot.ref} />
                <div className="flex flex-wrap gap-2">
                  {linkedTickets.map((ticket) => (
                    <Button key={ticket.id} size="sm" variant="outline" asChild>
                      <Link to="/tickets/$ticketId" params={{ ticketId: String(ticket.id) }}>
                        Open SDD-{ticket.id} <ExternalLinkIcon />
                      </Link>
                    </Button>
                  ))}
                  {externalUrl ? (
                    <Button size="sm" variant="outline" asChild>
                      <a href={externalUrl} target="_blank" rel="noreferrer">
                        Open source <ExternalLinkIcon />
                      </a>
                    </Button>
                  ) : null}
                </div>
                <pre className="whitespace-pre-wrap break-words text-sm">{source.text}</pre>
              </>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </Card>
  );
}
