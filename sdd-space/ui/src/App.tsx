import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircleIcon,
  BlocksIcon,
  HistoryIcon,
  ClipboardCheckIcon,
  FileDiffIcon,
  MenuIcon,
  NetworkIcon,
  KanbanSquareIcon,
  PlusIcon,
  RotateCwIcon,
  ScrollTextIcon,
  SettingsIcon,
  WorkflowIcon,
} from "lucide-react";
import { toast } from "sonner";
import { reviewClient, type SddRef } from "./lib/sdd-review";
import { api } from "./lib/api";
import type { SecurityStatus, WorkspaceChangeEvent } from "./types/workspace";
import type {
  ActivityEvent,
  GroupBy,
  ReviewFilter,
  TicketChangeEvent,
  TicketCollection,
  TicketDetail,
  TicketKind,
  TicketStatus,
  TicketType,
} from "./types/kanban";
import { ActivityPage } from "./components/ActivityPage";
import { AgentReloadBanner } from "./components/AgentReloadBanner";
import { BoardViews, Filters, type BoardView } from "./components/Filters";
import { FloatingPlanStepper } from "./components/FloatingPlanStepper";
import { monitorProgress, refreshMonitored, stopMonitoring } from "./lib/progress-monitors";
import { HierarchyPage } from "./components/HierarchyPage";
import { InstructionsPage } from "./components/InstructionsPage";
import { KanbanBoard } from "./components/KanbanBoard";
import { MindMapPage } from "./components/MindMapPage";
import { SkillDetailPage } from "./components/SkillDetailPage";
import { SkillsPage } from "./components/SkillsPage";
import { Summary } from "./components/Summary";
import { WorkflowPage } from "./components/WorkflowPage";
import { ThemeToggle } from "./components/ThemeToggle";
import { TicketComposer } from "./components/TicketComposer";
import { TicketDetailPage } from "./components/TicketDetailPage";
import { LoginPage } from "./components/LoginPage";
import { SettingsPage } from "./components/SettingsPage";
import { useSocketTickets } from "./hooks/useSocketTickets";
import { eventLabel, eventSummary, eventTone } from "./lib/events";
import { formatKind, formatType, ticketCode } from "./lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const SddReviewPage = lazy(() =>
  import("./components/SddReviewPage").then(({ SddReviewPage }) => ({
    default: SddReviewPage,
  })),
);

const SddKnowledgeExplorer = lazy(() =>
  import("./components/SddKnowledgeExplorer").then(({ SddKnowledgeExplorer }) => ({
    default: SddKnowledgeExplorer,
  })),
);

const ACTIVITY_PAGE_SIZE = 50;
const REFRESH_DEBOUNCE_MS = 150;

const defaultCollection: TicketCollection = {
  statuses: ["open", "in_progress", "in_review", "closed", "hold", "cancelled"],
  types: ["group", "feature", "task"],
  kinds: ["feature", "bugfix", "refactor", "chore", "docs", "test"],
  tickets: [],
};

function selectedIdFromPath() {
  const match = window.location.pathname.match(/^\/tickets\/(\d+)$/);
  return match ? Number(match[1]) : null;
}

type SddPage = "sddRuns" | "sddKnowledge" | "sddChanges";
type Page = "board" | "activity" | "instructions" | "skills" | "workflow" | "settings" | SddPage;
const sddPaths: Record<SddPage, string> = {
  sddRuns: "/sdd/runs",
  sddKnowledge: "/sdd/knowledge",
  sddChanges: "/sdd/changes",
};
function sddRunFromPath() {
  return new URLSearchParams(window.location.search).get("run");
}

function sddWorkItemFromPath(): SddRef | null {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("item");
  const revision = Number(params.get("revision"));
  const contentHash = params.get("hash");
  return id && Number.isSafeInteger(revision) && revision > 0 && contentHash ? { id, revision, contentHash } : null;
}

function pageFromPath(): Page {
  const path = window.location.pathname;
  if (path === "/activity") return "activity";
  if (path === "/instructions") return "instructions";
  if (path === "/workflows" || path.startsWith("/workflows/")) return "workflow";
  if (path === "/skills" || path.startsWith("/skills/")) return "skills";
  if (path === "/settings") return "settings";
  if (path === "/sdd/reviews" || path === sddPaths.sddRuns) return "sddRuns";
  if (path === sddPaths.sddKnowledge) return "sddKnowledge";
  if (path === sddPaths.sddChanges) return "sddChanges";
  return "board";
}

function settingsTabFromPath() {
  const tab = new URLSearchParams(window.location.search).get("tab");
  return tab && ["access", "credentials", "activity"].includes(tab) ? tab : "access";
}

function nameFromPath(section: string) {
  const match = window.location.pathname.match(new RegExp(`^/${section}/([a-z0-9-]+)$`));
  return match ? match[1] : null;
}

function mergeEvents(incoming: ActivityEvent[], current: ActivityEvent[]) {
  const byId = new Map<number, ActivityEvent>();
  for (const event of [...incoming, ...current]) byId.set(event.id, event);
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

function notify(event: TicketChangeEvent, open: (id: number) => void) {
  const code = ticketCode({
    id: event.ticket_id,
    type: event.ticket_type || "group",
  });
  const meta = [
    event.ticket_type ? formatType(event.ticket_type) : "",
    event.ticket_kind ? formatKind(event.ticket_kind) : "",
    event.actor,
    event.source === "sqlite" ? "via CLI" : "via UI",
  ]
    .filter(Boolean)
    .join(" · ");
  const detail = [event.ticket_title, eventSummary(event.type, event.payload)].filter(Boolean).join(" — ");
  const tone = eventTone(event.type);
  const show =
    tone === "rose"
      ? toast.error
      : tone === "emerald"
        ? toast.success
        : tone === "amber" || tone === "orange"
          ? toast.warning
          : toast.info;
  show(`${eventLabel(event.type)} · ${code}`, {
    id: event.id,
    description: (
      <span className="grid gap-0.5">
        {detail ? <span className="line-clamp-3 break-words">{detail}</span> : null}
        <span className="text-[11px] opacity-70">{meta}</span>
      </span>
    ),
    action: event.ticket_exists ? { label: "Open", onClick: () => open(event.ticket_id) } : undefined,
  });
}

function DetailSkeleton() {
  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-5 w-48" />
      </div>
      <Skeleton className="h-16 w-full" />
      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    </div>
  );
}

export default function App() {
  const [securityStatus, setSecurityStatus] = useState<SecurityStatus | null>(null);
  const [collection, setCollection] = useState<TicketCollection>(defaultCollection);
  const [selectedId, setSelectedId] = useState<number | null>(selectedIdFromPath);
  const [page, setPage] = useState<Page>(pageFromPath);
  const [sddRunId, setSddRunId] = useState(sddRunFromPath);
  const [sddWorkItem, setSddWorkItem] = useState(sddWorkItemFromPath);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sourceChangeAttention, setSourceChangeAttention] = useState(0);
  const [settingsTab, setSettingsTab] = useState<string>(settingsTabFromPath);
  const [skillName, setSkillName] = useState<string | null>(() => nameFromPath("skills"));
  const [workflowName, setWorkflowName] = useState<string | null>(() => nameFromPath("workflows"));
  // Bumped when skills or the workflow change (from the UI, an agent, an editor, or git) so those pages refetch.
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const [boardView, setBoardView] = useState<BoardView>("kanban");
  const [knowledgeClient] = useState(reviewClient);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [activityCursor, setActivityCursor] = useState<number | null>(null);
  const [activityHasMore, setActivityHasMore] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [typesSelected, setTypesSelected] = useState<TicketType[]>([]);
  const [kindsSelected, setKindsSelected] = useState<TicketKind[]>([]);
  const [statusesSelected, setStatusesSelected] = useState<TicketStatus[]>([]);
  const [reviewsSelected, setReviewsSelected] = useState<ReviewFilter[]>([]);
  const [groupBy, setGroupBy] = useState<GroupBy>("status");
  const [error, setError] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // A monitor that was closed stays closed for that ticket, rather than reappearing on its next progress line.
  const dismissedProgress = useRef<Set<number>>(new Set());
  // Agents run in parallel, so this is every ticket being watched, most recently active first.
  const [monitoredTickets, setMonitoredTickets] = useState<TicketDetail[]>([]);
  // Read by the socket handler, which must not be rebuilt every time a step lands.
  const monitoredIds = useRef<Set<number>>(new Set());
  const refreshTimer = useRef<number | null>(null);
  const selectedIdRef = useRef(selectedId);
  const activityLoadingRef = useRef(false);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    monitoredIds.current = new Set(monitoredTickets.map((item) => item.id));
  }, [monitoredTickets]);

  const refreshTickets = useCallback(async () => {
    try {
      setCollection(await api.tickets());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tickets");
    }
  }, []);

  const backToBoard = useCallback(() => {
    setPage("board");
    setSelectedId(null);
    setDetail(null);
    if (window.location.pathname + window.location.search !== "/") window.history.pushState({}, "", "/");
  }, []);

  const openTicket = useCallback((id: number) => {
    setPage("board");
    setSelectedId(id);
    window.history.pushState({}, "", `/tickets/${id}`);
  }, []);

  const openSkills = useCallback(() => {
    setPage("skills");
    setSkillName(null);
    setSelectedId(null);
    setDetail(null);
    window.history.pushState({}, "", "/skills");
  }, []);

  const openInstructions = useCallback(() => {
    setPage("instructions");
    setSelectedId(null);
    setDetail(null);
    window.history.pushState({}, "", "/instructions");
  }, []);

  const openSkill = useCallback((name: string) => {
    setPage("skills");
    setSkillName(name);
    window.history.pushState({}, "", `/skills/${name}`);
  }, []);

  const openWorkflow = useCallback(() => {
    setPage("workflow");
    setWorkflowName(null);
    setSelectedId(null);
    setDetail(null);
    window.history.pushState({}, "", "/workflows");
  }, []);

  const openWorkflowNamed = useCallback((name: string) => {
    setPage("workflow");
    setWorkflowName(name || null);
    window.history.pushState({}, "", name ? `/workflows/${name}` : "/workflows");
  }, []);

  const openSettings = useCallback((tab?: string) => {
    setPage("settings");
    setSettingsTab(tab || "access");
    setSelectedId(null);
    setDetail(null);
    window.history.pushState({}, "", tab ? `/settings?tab=${tab}` : "/settings");
  }, []);

  const openSddPage = useCallback((next: SddPage, runId?: string) => {
    setPage(next);
    setSddRunId(runId ?? null);
    setSddWorkItem(null);
    setSelectedId(null);
    setDetail(null);
    const path = sddPaths[next] + (runId ? "?run=" + encodeURIComponent(runId) : "");
    if (path !== window.location.pathname + window.location.search) window.history.pushState({}, "", path);
  }, []);

  function openBoard() {
    setBoardView("kanban");
    backToBoard();
  }

  const refreshDetail = useCallback(
    async (id: number | null) => {
      if (!id) {
        setDetail(null);
        return;
      }
      try {
        setDetail(await api.ticket(id));
        setError(null);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to load ticket";
        if (message.includes("not found")) backToBoard();
        setError(message);
      }
    },
    [backToBoard],
  );

  const refreshActivity = useCallback(async () => {
    try {
      const data = await api.activity({ limit: ACTIVITY_PAGE_SIZE });
      setActivity((current) => {
        const oldestIncoming = data.events[data.events.length - 1]?.id;
        // Event ids are contiguous, so a gap between the first page and the loaded list means the list is stale.
        const contiguous = current.length > 0 && oldestIncoming !== undefined && oldestIncoming <= current[0].id + 1;
        if (!contiguous) {
          setActivityCursor(data.next_cursor);
          setActivityHasMore(data.has_more);
          return data.events;
        }
        return mergeEvents(data.events, current);
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load activity");
    }
  }, []);

  const loadMoreActivity = useCallback(async () => {
    if (activityLoadingRef.current || !activityHasMore || !activityCursor) return;
    activityLoadingRef.current = true;
    setActivityLoading(true);
    try {
      const data = await api.activity({
        limit: ACTIVITY_PAGE_SIZE,
        before: activityCursor,
      });
      setActivity((current) => mergeEvents(current, data.events));
      setActivityCursor(data.next_cursor);
      setActivityHasMore(data.has_more);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load older activity");
    } finally {
      activityLoadingRef.current = false;
      setActivityLoading(false);
    }
  }, [activityCursor, activityHasMore]);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshTickets();
      await refreshDetail(selectedId);
      if (page === "activity") await refreshActivity();
      if (page === "instructions") setWorkspaceVersion((value) => value + 1);
    } finally {
      setRefreshing(false);
    }
  }, [page, refreshActivity, refreshDetail, refreshTickets, selectedId]);

  const refreshAllRef = useRef(refreshAll);
  useEffect(() => {
    refreshAllRef.current = refreshAll;
  }, [refreshAll]);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      refreshAllRef.current();
    }, REFRESH_DEBOUNCE_MS);
  }, []);

  const handleSocketChange = useCallback(
    (event: TicketChangeEvent) => {
      notify(event, openTicket);
      if (
        event.type === "ticket.progress_logged" &&
        event.payload.step_status &&
        !dismissedProgress.current.has(event.ticket_id)
      ) {
        api
          .ticket(event.ticket_id)
          .then((ticket) => setMonitoredTickets((current) => monitorProgress(current, ticket)))
          .catch(() => undefined);
      } else if (monitoredIds.current.has(event.ticket_id)) {
        api
          .ticket(event.ticket_id)
          .then((ticket) => setMonitoredTickets((current) => refreshMonitored(current, ticket)))
          .catch(() => setMonitoredTickets((current) => stopMonitoring(current, event.ticket_id)));
      }
      if (event.type === "ticket.deleted" && event.ticket_id === selectedIdRef.current) backToBoard();
      // Starting or reloading a task changes which tasks drift from the workflow.
      if (event.type === "ticket.implementation_started" || event.type === "ticket.workspace_reloaded")
        setWorkspaceVersion((value) => value + 1);
      scheduleRefresh();
    },
    [backToBoard, openTicket, scheduleRefresh],
  );

  const handleWorkspaceChange = useCallback(
    (event: WorkspaceChangeEvent) => {
      setWorkspaceVersion((value) => value + 1);
      // UI-originated changes are already visible to the person who made them; announce the others.
      if (event.source !== "fs") return;
      const label =
        event.kind === "workflow"
          ? "Workflow changed on disk"
          : event.kind === "instructions"
            ? "Instructions changed on disk"
            : "Skills changed on disk";
      const action =
        event.kind === "workflow"
          ? { label: "Open workflow", onClick: openWorkflow }
          : event.kind === "instructions"
            ? { label: "Open instructions", onClick: openInstructions }
            : { label: "Open skills", onClick: openSkills };
      toast.info(label, {
        id: `workspace-${event.kind}`,
        description:
          event.kind === "instructions"
            ? "AGENTS.md or PROJECTS.md changed outside SDD Space."
            : "Edited by an agent, an editor, or a git checkout. Running tasks are told to reload on their next command.",
        action,
      });
    },
    [openInstructions, openSkills, openWorkflow],
  );

  const authenticated = Boolean(securityStatus?.authenticated);
  useSocketTickets(handleSocketChange, handleWorkspaceChange, authenticated);

  useEffect(() => {
    api
      .securityStatus()
      .then(setSecurityStatus)
      .catch(() =>
        setSecurityStatus({
          lanEnabled: true,
          authenticationRequired: true,
          authenticated: false,
        }),
      );
  }, []);

  useEffect(() => {
    const handleUnauthorized = () =>
      setSecurityStatus((value) => (value ? { ...value, authenticated: false, authenticationRequired: true } : value));
    window.addEventListener("sdd-space:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("sdd-space:unauthorized", handleUnauthorized);
  }, []);

  useEffect(() => {
    if (authenticated) refreshAll();
  }, [authenticated, refreshAll]);

  useEffect(() => {
    const onPopState = () => {
      setSelectedId(selectedIdFromPath());
      setPage(pageFromPath());
      setSddRunId(sddRunFromPath());
      setSddWorkItem(sddWorkItemFromPath());
      setSettingsTab(settingsTabFromPath());
      setSkillName(nameFromPath("skills"));
      setWorkflowName(nameFromPath("workflows"));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    refreshDetail(selectedId);
  }, [refreshDetail, selectedId]);

  useEffect(() => {
    if (page === "activity") refreshActivity();
  }, [page, refreshActivity]);

  const filteredTickets = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return collection.tickets.filter((ticket) => {
      const haystack = [
        ticket.title,
        ticket.type,
        ticket.kind,
        ticket.status,
        ticket.branch,
        ticket.pr_url,
        ticket.pr_number,
        ticket.pr_status,
        ticket.pipeline_status,
        ticket.pipeline_url,
        ticket.action_items,
        ticket.user_comments,
        ticket.open_questions,
        ticket.specification,
        ticket.execution_plan,
        ticket.source_type,
        ticket.source_id,
      ]
        .join(" ")
        .toLowerCase();
      if (normalizedQuery && !haystack.includes(normalizedQuery)) return false;
      if (typesSelected.length && !typesSelected.includes(ticket.type)) return false;
      if (kindsSelected.length && (!ticket.kind || !kindsSelected.includes(ticket.kind))) return false;
      if (statusesSelected.length && !statusesSelected.includes(ticket.status)) return false;
      if (reviewsSelected.length) {
        const reviewState: ReviewFilter = ticket.user_reviewed ? "approved" : "pending";
        if (!reviewsSelected.includes(reviewState)) return false;
      }
      return true;
    });
  }, [collection.tickets, kindsSelected, query, reviewsSelected, statusesSelected, typesSelected]);

  const resetFilters = useCallback(() => {
    setQuery("");
    setTypesSelected([]);
    setKindsSelected([]);
    setStatusesSelected([]);
    setReviewsSelected([]);
  }, []);

  const openActivity = useCallback(() => {
    setPage("activity");
    setSelectedId(null);
    setDetail(null);
    setActivity([]);
    setActivityCursor(null);
    setActivityHasMore(false);
    window.history.pushState({}, "", "/activity");
  }, []);

  const runAction = useCallback(
    async (id: number, action: string, body?: Record<string, unknown>) => {
      try {
        await api.action(id, action, body);
        await refreshAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Action failed");
      }
    },
    [refreshAll],
  );

  const moveTicket = useCallback(
    async (id: number, nextStatus: TicketStatus) => {
      const ticket = collection.tickets.find((item) => item.id === id);
      if (!ticket || ticket.status === nextStatus) return;
      try {
        await api.moveTicket(id, nextStatus);
        await refreshAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Move failed");
      }
    },
    [collection.tickets, refreshAll],
  );

  const createTicket = useCallback(
    async (data: Record<string, FormDataEntryValue>) => {
      try {
        const ticket = await api.createTicket(data);
        setComposerOpen(false);
        openTicket(ticket.id);
        await refreshAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Create failed");
      }
    },
    [openTicket, refreshAll],
  );

  const saveTicket = useCallback(
    async (id: number, data: Record<string, FormDataEntryValue | string>): Promise<boolean> => {
      try {
        await api.updateTicket(id, data);
        await refreshAll();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Save failed");
        return false;
      }
    },
    [refreshAll],
  );

  const deleteTicket = useCallback(
    async (id: number) => {
      const childCount = collection.tickets.filter((item) => item.parent_id === id).length;
      try {
        await api.deleteTicket(id, childCount > 0);
        if (selectedIdRef.current === id) backToBoard();
        await refreshTickets();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Delete failed");
      }
    },
    [backToBoard, collection.tickets, refreshTickets],
  );

  const navigation = [
    { page: "board", label: "Board", icon: KanbanSquareIcon, open: openBoard },
    { page: "activity", label: "Activity", icon: HistoryIcon, open: openActivity },
    { page: "instructions", label: "Instructions", icon: ScrollTextIcon, open: openInstructions },
    { page: "skills", label: "Skills", icon: BlocksIcon, open: openSkills },
    { page: "workflow", label: "Workflow Editor", icon: WorkflowIcon, open: openWorkflow },
    { page: "sddRuns", label: "Workflow Runs", icon: ClipboardCheckIcon, open: () => openSddPage("sddRuns") },
    { page: "sddKnowledge", label: "Knowledge Graph", icon: NetworkIcon, open: () => openSddPage("sddKnowledge") },
    { page: "sddChanges", label: "Source Changes", icon: FileDiffIcon, open: () => openSddPage("sddChanges") },
    { page: "settings", label: "Settings", icon: SettingsIcon, open: () => openSettings() },
  ] as const;
  function navigationLinks() {
    return navigation.map(({ page: item, label, icon: Icon, open }) => {
      const active = page === item;
      return (
        <Button
          key={item}
          variant={active ? "secondary" : "ghost"}
          size="sm"
          className="w-full justify-start px-3"
          aria-current={active ? "page" : undefined}
          onClick={() => {
            open();
            setNavigationOpen(false);
          }}
        >
          <Icon /> {label}
          {item === "sddChanges" && sourceChangeAttention > 0 ? (
            <Badge variant="secondary" className="ml-auto" aria-label={`${sourceChangeAttention} awaiting your review`}>
              {sourceChangeAttention}
            </Badge>
          ) : null}
        </Button>
      );
    });
  }

  if (!securityStatus) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <RotateCwIcon className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!securityStatus.authenticated) {
    return (
      <LoginPage
        onAuthenticated={() =>
          setSecurityStatus((value) =>
            value ? { ...value, authenticated: true, authenticationRequired: false } : value,
          )
        }
      />
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground [--app-bar-height:57px]">
      <header className="sticky top-0 z-30 h-[var(--app-bar-height)] border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="mx-auto flex max-w-[1800px] items-center gap-2 px-4 py-2.5 sm:px-6">
          <button
            className="flex min-w-0 shrink-0 items-center gap-2.5 rounded-md text-left"
            type="button"
            onClick={backToBoard}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-linear-to-br from-violet-500 to-fuchsia-500 text-white shadow-sm shadow-violet-500/30">
              <KanbanSquareIcon className="size-4" />
            </span>
            <span className="min-w-0 max-sm:hidden">
              <span className="block truncate text-sm font-semibold leading-tight">SDD Space</span>
              <span className="block truncate text-[11px] leading-tight text-muted-foreground">
                Agent tickets · plans · trace
              </span>
            </span>
          </button>
          <Sheet open={navigationOpen} onOpenChange={setNavigationOpen}>
            <SheetTrigger asChild>
              <Button className="lg:hidden" variant="ghost" size="icon" aria-label="Open navigation">
                <MenuIcon />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[min(18rem,85vw)]" aria-describedby={undefined}>
              <SheetHeader>
                <SheetTitle>SDD Space</SheetTitle>
              </SheetHeader>
              <nav aria-label="Workspace navigation" className="grid content-start gap-1 overflow-auto px-3 pb-4">
                {navigationLinks()}
              </nav>
            </SheetContent>
          </Sheet>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Refresh" onClick={refreshAll} disabled={refreshing}>
                  <RotateCwIcon className={cn(refreshing && "animate-spin")} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Refresh</TooltipContent>
            </Tooltip>
            <ThemeToggle />
            <Button size="sm" className="ml-1" onClick={() => setComposerOpen(true)}>
              <PlusIcon /> <span className="max-sm:hidden">New ticket</span>
            </Button>
          </div>
        </div>
      </header>

      <div className="flex w-full items-start">
        <aside className="sticky top-[var(--app-bar-height)] hidden h-[calc(100dvh-var(--app-bar-height))] w-48 shrink-0 overflow-auto border-r bg-background p-3 lg:block">
          <nav aria-label="Workspace navigation" className="grid gap-1">
            {navigationLinks()}
          </nav>
        </aside>
        <main className="mx-auto min-w-0 flex-1 px-4 pt-5 pb-10 sm:px-6" style={{ maxWidth: 1800 }}>
          {error ? (
            <div
              className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
              <button
                className="ml-auto text-xs underline-offset-2 hover:underline"
                type="button"
                onClick={() => setError(null)}
              >
                Dismiss
              </button>
            </div>
          ) : null}

          <AgentReloadBanner refreshKey={workspaceVersion} onOpenSkills={openSkills} onOpenWorkflows={openWorkflow} />

          {page === "activity" ? (
            <ActivityPage
              events={activity}
              hasMore={activityHasMore}
              loading={activityLoading}
              onLoadMore={loadMoreActivity}
              onBack={backToBoard}
              onOpen={openTicket}
            />
          ) : page === "sddKnowledge" ? (
            <section className="mx-auto grid w-full min-w-0 max-w-7xl gap-5">
              <h1 className="text-xl font-semibold">Knowledge Graph</h1>
              <Suspense fallback={<DetailSkeleton />}>
                <SddKnowledgeExplorer client={knowledgeClient} tickets={collection.tickets} />
              </Suspense>
            </section>
          ) : page === "sddRuns" || page === "sddChanges" ? (
            <Suspense fallback={<DetailSkeleton />}>
              <SddReviewPage
                view={page === "sddRuns" ? "board" : "changes"}
                runId={page === "sddRuns" ? sddRunId : null}
                workItem={page === "sddRuns" ? sddWorkItem : null}
                onOpenRun={(id) => openSddPage("sddRuns", id)}
                onSourceChangeAttention={setSourceChangeAttention}
              />
            </Suspense>
          ) : page === "instructions" ? (
            <InstructionsPage refreshKey={workspaceVersion} onBack={backToBoard} onError={setError} />
          ) : page === "skills" ? (
            skillName ? (
              <SkillDetailPage
                name={skillName}
                refreshKey={workspaceVersion}
                onBack={openSkills}
                onOpenWorkflow={openWorkflowNamed}
                onError={setError}
              />
            ) : (
              <SkillsPage refreshKey={workspaceVersion} onBack={backToBoard} onOpen={openSkill} onError={setError} />
            )
          ) : page === "settings" ? (
            <SettingsPage
              tab={settingsTab}
              onTabChange={setSettingsTab}
              onBack={backToBoard}
              onError={setError}
              onLogout={() =>
                setSecurityStatus((value) =>
                  value
                    ? {
                        ...value,
                        authenticated: false,
                        authenticationRequired: true,
                      }
                    : value,
                )
              }
            />
          ) : page === "workflow" ? (
            <WorkflowPage
              name={workflowName}
              refreshKey={workspaceVersion}
              onBack={backToBoard}
              onSelectWorkflow={openWorkflowNamed}
              onOpenTicket={openTicket}
              onError={setError}
            />
          ) : selectedId ? (
            detail && detail.id === selectedId ? (
              <TicketDetailPage
                ticket={detail}
                tickets={collection.tickets}
                statuses={collection.statuses}
                types={collection.types}
                kinds={collection.kinds}
                onBack={backToBoard}
                onOpen={openTicket}
                onMove={moveTicket}
                onAction={runAction}
                onSave={saveTicket}
                onDelete={deleteTicket}
              />
            ) : (
              <DetailSkeleton />
            )
          ) : (
            <BoardViews view={boardView} onView={setBoardView}>
              <Summary tickets={filteredTickets} statuses={collection.statuses} />
              <Filters
                query={query}
                typesSelected={typesSelected}
                kindsSelected={kindsSelected}
                statusesSelected={statusesSelected}
                reviewsSelected={reviewsSelected}
                groupBy={groupBy}
                types={collection.types}
                kinds={collection.kinds}
                statuses={collection.statuses}
                view={boardView}
                shown={filteredTickets.length}
                total={collection.tickets.length}
                onQuery={setQuery}
                onTypes={setTypesSelected}
                onKinds={setKindsSelected}
                onStatuses={setStatusesSelected}
                onReviews={setReviewsSelected}
                onGroupBy={setGroupBy}
                onReset={resetFilters}
              />
              {boardView === "kanban" ? (
                <KanbanBoard
                  tickets={filteredTickets}
                  allTickets={collection.tickets}
                  statuses={collection.statuses}
                  types={collection.types}
                  kinds={collection.kinds}
                  groupBy={groupBy}
                  onOpen={openTicket}
                  onMove={moveTicket}
                  onAction={runAction}
                />
              ) : boardView === "list" ? (
                <HierarchyPage tickets={filteredTickets} allTickets={collection.tickets} onOpen={openTicket} />
              ) : (
                <MindMapPage tickets={filteredTickets} onOpen={openTicket} />
              )}
            </BoardViews>
          )}
        </main>
      </div>
      <FloatingPlanStepper
        tickets={monitoredTickets}
        gutter={0}
        onOpen={(id) => {
          dismissedProgress.current.delete(id);
          openTicket(id);
        }}
        onClose={(id) => {
          dismissedProgress.current.add(id);
          setMonitoredTickets((current) => stopMonitoring(current, id));
        }}
      />
      <TicketComposer
        open={composerOpen}
        onOpenChange={setComposerOpen}
        types={collection.types}
        kinds={collection.kinds}
        tickets={collection.tickets}
        onCreate={createTicket}
      />
    </div>
  );
}
