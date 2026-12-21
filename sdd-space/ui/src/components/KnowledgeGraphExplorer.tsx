import { lazy, Suspense, useEffect, useState } from "react";
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  NetworkIcon,
  UnfoldHorizontalIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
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
import { workItemHref, type ReviewClient, type SddRef, type SourceView } from "@/lib/sdd-review";
import type { TicketListItem } from "@/types/kanban";
import { formatStatus } from "@/lib/format";
import { Pin } from "./SddRunReview";
import {
  activeNode,
  adjacentEdges,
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
  const [mode, setMode] = useState<"3d" | "list">("3d");
  const [unavailable, setUnavailable] = useState<string>();
  const currentNavigation =
    navigation?.initial === initial && navigation.focusRequest === focusRequest ? navigation : undefined;
  const graph = currentNavigation?.graph ?? (focusRequest ? focusNode(initial, focusRequest.key) : initial);
  const scope = currentNavigation?.scope;
  const selectedEdge = currentNavigation?.edge;
  const active = activeNode(graph);
  const current = graph.nodes.get(active);
  const neighbors = adjacentEdges(graph, active);
  const edge = selectedEdge ? graph.edges.get(selectedEdge) : undefined;

  function navigate(graph: KnowledgeGraph, edge?: string) {
    setNavigation({ initial, focusRequest, graph, edge, scope });
  }

  function isolate(root: string, depth: number) {
    const branch = isolateBranch(full, root, depth);
    setNavigation({ initial, focusRequest, graph: branch, scope: { root, depth, graph: branch } });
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
          <a href={`/tickets/${current.ticketId}`}>
            <ExternalLinkIcon /> Open SDD-{current.ticketId}
          </a>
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
                <a href={workItemHref(node.ref)} className="whitespace-normal">
                  <span className="min-w-0 break-words">{node.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {distance ? `${distance} hop${distance === 1 ? "" : "s"}` : "Selected"}
                  </span>
                </a>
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
      <Button variant="outline" size="xs" onClick={() => isolate(active, 1)}>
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
    <Card className="grid min-w-0 gap-3 p-4">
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
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant={mode === "3d" ? "default" : "outline"}
            onClick={() => {
              setUnavailable(undefined);
              setMode("3d");
            }}
            aria-pressed={mode === "3d"}
          >
            {unavailable ? "Retry 3D" : "3D"}
          </Button>
          <Button
            size="sm"
            variant={mode === "list" ? "default" : "outline"}
            onClick={() => setMode("list")}
            aria-pressed={mode === "list"}
          >
            List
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
          <Button variant="outline" size="sm" onClick={() => setNavigation(undefined)}>
            Restore graph
          </Button>
        </div>
      ) : null}
      {unavailable ? (
        <p role="status" className="text-sm text-muted-foreground">
          {unavailable} You can still explore the graph in list view.
        </p>
      ) : null}
      {graph.nodes.size === 0 ? (
        <p className="rounded-lg border bg-muted/30 p-6 text-sm text-muted-foreground">
          {filtered ? "No graph nodes match these filters." : "This project has no visible knowledge yet."}
        </p>
      ) : (
        <div
          className={
            mode === "3d" ? "grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(250px,310px)]" : "grid min-w-0 gap-3"
          }
        >
          {mode === "3d" ? (
            <div className="grid min-w-0 content-start gap-2">
              <Suspense
                fallback={
                  <div className="grid min-h-[320px] place-items-center rounded-lg bg-muted text-sm text-muted-foreground">
                    Loading 3D view…
                  </div>
                }
              >
                <Viewport
                  graph={graph}
                  selectedEdge={selectedEdge}
                  fitScope={scope?.graph ?? initial}
                  actions={actions}
                  onNode={focus}
                  onEdge={selectEdge}
                  onUnavailable={(reason) => {
                    setUnavailable(reason);
                    setMode("list");
                  }}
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
          ) : null}
          {mode === "list" ? (
            <section
              aria-label="Graph nodes"
              className="grid max-h-56 min-w-0 gap-1 overflow-auto rounded-lg border p-2"
            >
              {[...graph.nodes].map(([key, node]) => {
                const hasHighlight =
                  node.kind === "board_ticket" &&
                  ((node.planVersion ?? 0) > 1 || (node.pendingFeedbackCount ?? 0) > 0);
                return (
                  <Button
                    key={key}
                    variant={key === active ? "secondary" : "ghost"}
                    size="sm"
                    className="h-auto justify-start text-left whitespace-normal"
                    onClick={() => focus(key)}
                  >
                    {node.ticketId !== undefined ? `SDD-${node.ticketId} · ` : ""}
                    {node.name}
                    {hasHighlight ? (
                      <Badge
                        variant="outline"
                        className={
                          (node.pendingFeedbackCount ?? 0) > 0
                            ? "ml-auto shrink-0 border-orange-400/70 text-orange-600 dark:text-orange-300"
                            : "ml-auto shrink-0 border-amber-400/70 text-amber-600 dark:text-amber-300"
                        }
                      >
                        {(node.pendingFeedbackCount ?? 0) > 0 ? "feedback" : `v${node.planVersion}`}
                      </Badge>
                    ) : null}
                  </Button>
                );
              })}
            </section>
          ) : null}
          <aside
            className="grid min-w-0 content-start gap-3 rounded-lg border bg-background p-3"
            aria-label="Selected knowledge and relationships"
          >
            {current ? (
              <>
                <div className="grid min-w-0 gap-1">
                  <Badge variant="secondary" className="capitalize">
                    {display(current.kind)}
                  </Badge>
                  <h3 className="break-words text-base font-semibold">{current.name}</h3>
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
                </div>
                {mode === "list" ? actions : null}
                <h4 className="text-sm font-medium">Connected knowledge</h4>
                <div className="grid max-h-[360px] gap-1.5 overflow-auto">
                  {neighbors.map(({ key, edge, neighbor, incoming }) => (
                    <div
                      key={key}
                      className={`grid gap-1 rounded-md border p-2 ${selectedEdge === key ? "border-primary" : ""}`}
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
                    <p className="text-sm text-muted-foreground">No visible relationships.</p>
                  ) : null}
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Select a node to view its relationships.</p>
            )}
          </aside>
        </div>
      )}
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
                      <a href={`/tickets/${ticket.id}`}>
                        Open SDD-{ticket.id} <ExternalLinkIcon />
                      </a>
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
