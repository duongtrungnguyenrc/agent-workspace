import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircleIcon,
  BlocksIcon,
  BotIcon,
  GaugeIcon,
  HistoryIcon,
  KanbanSquareIcon,
  PlusIcon,
  RotateCwIcon,
  ScrollTextIcon,
  SettingsIcon,
  UsersIcon,
  WorkflowIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "./lib/api";
import { reconnectSocket } from "./lib/socket";
import {
  AGENT_DRAWER_EVENT,
  COWORK_DRAWER_EVENT,
} from "./lib/agent-drawer";
import type {
  SecurityStatus,
  WorkspaceChangeEvent,
  WorkspaceIdentity,
} from "./types/workspace";
import type { WaitingAgentInput } from "./types/gateway";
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
import { Filters, type BoardView } from "./components/Filters";
import { AgentPanel, readPanelWidth } from "./components/AgentPanel";
import { FloatingPlanStepper } from "./components/FloatingPlanStepper";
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
import { JoinPage } from "./components/JoinPage";
import { PresenceBar } from "./components/PresenceBar";
import { MentionBell } from "./components/MentionBell";
import { CoWorkInbox } from "./components/CoWorkInbox";
import {
  CoWorkPanelDrawer,
  readCoworkPanelWidth,
} from "./components/CoWorkPanelDrawer";
import { RemoteBadge } from "./components/RemoteBadge";
import { SettingsPage } from "./components/SettingsPage";
import { OperationsPage } from "./components/OperationsPage";
import { useSocketTickets } from "./hooks/useSocketTickets";
import { useWaitingAgents } from "./hooks/useWaitingAgents";
import { eventLabel, eventSummary, eventTone } from "./lib/events";
import { usePresence } from "./lib/presence";
import { formatKind, formatType, ticketCode } from "./lib/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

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

type Page =
  | "board"
  | "activity"
  | "instructions"
  | "skills"
  | "workflow"
  | "settings"
  | "operations";

function pageFromPath(): Page {
  const path = window.location.pathname;
  if (path === "/activity") return "activity";
  if (path === "/instructions") return "instructions";
  if (path === "/workflows" || path.startsWith("/workflows/"))
    return "workflow";
  if (path === "/skills" || path.startsWith("/skills/")) return "skills";
  if (path === "/settings") return "settings";
  if (path === "/operations") return "operations";
  return "board";
}

function settingsTabFromPath() {
  return new URLSearchParams(window.location.search).get("tab") || "providers";
}

function nameFromPath(section: string) {
  const match = window.location.pathname.match(
    new RegExp(`^/${section}/([a-z0-9-]+)$`),
  );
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
  const detail = [event.ticket_title, eventSummary(event.type, event.payload)]
    .filter(Boolean)
    .join(" — ");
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
        {detail ? (
          <span className="line-clamp-3 break-words">{detail}</span>
        ) : null}
        <span className="text-[11px] opacity-70">{meta}</span>
      </span>
    ),
    action: event.ticket_exists
      ? { label: "Open", onClick: () => open(event.ticket_id) }
      : undefined,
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
  const [identity, setIdentity] = useState<WorkspaceIdentity | null>(null);
  const [securityStatus, setSecurityStatus] = useState<SecurityStatus | null>(
    null,
  );
  const [collection, setCollection] =
    useState<TicketCollection>(defaultCollection);
  const [selectedId, setSelectedId] = useState<number | null>(
    selectedIdFromPath,
  );
  const [page, setPage] = useState<Page>(pageFromPath);
  const [settingsTab, setSettingsTab] = useState<string>(settingsTabFromPath);
  // The agent rides along beside every page, so a ticket stays readable while it works.
  const [agentOpen, setAgentOpen] = useState(
    () => window.location.pathname === "/agent",
  );
  // The toggle appears only once a provider is configured and reachable.
  const [agentReady, setAgentReady] = useState(false);
  // Remounts the console so a request from another ticket starts on that ticket.
  const [agentKey, setAgentKey] = useState(0);
  const [agentWidth, setAgentWidth] = useState(readPanelWidth);
  const agentReturnPath = useRef<string | null>(null);
  /**
   * Co-work rides along the same way the agent does, and for the same reason: working a ticket with somebody is
   * something you do while looking at the board and the ticket, not instead of them.
   */
  const [coworkOpen, setCoworkOpen] = useState(
    () => window.location.pathname === "/cowork",
  );
  const [coworkTicketId, setCoworkTicketId] = useState(
    () => Number(new URLSearchParams(window.location.search).get("ticket")) || 0,
  );
  const [coworkWidth, setCoworkWidth] = useState(readCoworkPanelWidth);
  /** How many workspaces are on the ticket in front of you, which is what makes the toggle worth showing. */
  const [coworkers, setCoworkers] = useState(0);
  const openCowork = useCallback((ticketId: number) => {
    setCoworkTicketId(ticketId);
    setCoworkOpen(true);
    // Only one panel fits the edge at a time, and two would each be too narrow to use.
    setAgentOpen(false);
  }, []);
  const [skillName, setSkillName] = useState<string | null>(() =>
    nameFromPath("skills"),
  );
  const [workflowName, setWorkflowName] = useState<string | null>(() =>
    nameFromPath("workflows"),
  );
  // Bumped when skills or the workflow change (from the UI, an agent, an editor, or git) so those pages refetch.
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const [boardView, setBoardView] = useState<BoardView>("kanban");
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [activityCursor, setActivityCursor] = useState<number | null>(null);
  const [activityHasMore, setActivityHasMore] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [query, setQuery] = useState("");
  // Tickets the search found by meaning rather than by words. Empty whenever no embedding model is configured.
  const [semantic, setSemantic] = useState<Set<number>>(new Set());
  const [typesSelected, setTypesSelected] = useState<TicketType[]>([]);
  const [kindsSelected, setKindsSelected] = useState<TicketKind[]>([]);
  const [statusesSelected, setStatusesSelected] = useState<TicketStatus[]>([]);
  const [reviewsSelected, setReviewsSelected] = useState<ReviewFilter[]>([]);
  const [groupBy, setGroupBy] = useState<GroupBy>("status");
  const [error, setError] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // A monitor that was closed stays closed for that ticket, rather than reappearing on its next progress line.
  const dismissedProgress = useRef<number | null>(null);
  const [monitoredTicket, setMonitoredTicket] = useState<TicketDetail | null>(
    null,
  );
  const refreshTimer = useRef<number | null>(null);
  const selectedIdRef = useRef(selectedId);
  const activityLoadingRef = useRef(false);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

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
    window.history.pushState({}, "", "/");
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
    window.history.pushState(
      {},
      "",
      name ? `/workflows/${name}` : "/workflows",
    );
  }, []);

  const openSettings = useCallback((tab?: string) => {
    setPage("settings");
    setSettingsTab(tab || "providers");
    setSelectedId(null);
    setDetail(null);
    window.history.pushState(
      {},
      "",
      tab ? `/settings?tab=${tab}` : "/settings",
    );
  }, []);

  const openAgentAt = useCallback((href: string) => {
    if (window.location.pathname !== "/agent")
      agentReturnPath.current = `${window.location.pathname}${window.location.search}`;
    window.history.pushState({}, "", href);
    setAgentKey((value) => value + 1);
    setAgentOpen(true);
  }, []);

  const openAgentConversation = useCallback(
    (conversationId: string, ticketId?: number | null) => {
      const params = new URLSearchParams();
      if (ticketId) params.set("ticket", String(ticketId));
      params.set("conversation", conversationId);
      openAgentAt(`/agent?${params.toString()}`);
    },
    [openAgentAt],
  );

  const toggleAgent = useCallback(
    (open: boolean) => {
      if (open) {
        setCoworkOpen(false);
        openAgentAt("/agent");
        return;
      }
      setAgentOpen(false);
      if (window.location.pathname === "/agent") {
        window.history.pushState({}, "", agentReturnPath.current || "/");
        agentReturnPath.current = null;
      }
    },
    [openAgentAt],
  );

  const openOperations = useCallback(() => {
    setPage("operations");
    setSelectedId(null);
    setDetail(null);
    window.history.pushState({}, "", "/operations");
  }, []);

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
        const message =
          err instanceof Error ? err.message : "Failed to load ticket";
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
        const contiguous =
          current.length > 0 &&
          oldestIncoming !== undefined &&
          oldestIncoming <= current[0].id + 1;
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
    if (activityLoadingRef.current || !activityHasMore || !activityCursor)
      return;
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
      setError(
        err instanceof Error ? err.message : "Failed to load older activity",
      );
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
        dismissedProgress.current !== event.ticket_id
      ) {
        api
          .ticket(event.ticket_id)
          .then(setMonitoredTicket)
          .catch(() => undefined);
      } else if (monitoredTicket?.id === event.ticket_id) {
        api
          .ticket(event.ticket_id)
          .then(setMonitoredTicket)
          .catch(() => setMonitoredTicket(null));
      }
      if (
        event.type === "ticket.deleted" &&
        event.ticket_id === selectedIdRef.current
      )
        backToBoard();
      // Starting or reloading a task changes which tasks drift from the workflow.
      if (
        event.type === "ticket.implementation_started" ||
        event.type === "ticket.workspace_reloaded"
      )
        setWorkspaceVersion((value) => value + 1);
      scheduleRefresh();
    },
    [backToBoard, monitoredTicket?.id, openTicket, scheduleRefresh],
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
            ? "AGENTS.md or PROJECTS.md changed outside Vibe Kanban."
            : "Edited by an agent, an editor, or a git checkout. Running tasks are told to reload on their next command.",
        action,
      });
    },
    [openInstructions, openSkills, openWorkflow],
  );

  const authenticated = Boolean(securityStatus?.authenticated);
  // Until identity has loaded, assume the owner: a single-machine workspace has no members and must not flicker.
  const isOwner = (identity?.role ?? "owner") === "owner";
  const present = usePresence({
    view: selectedId ? "ticket" : agentOpen ? "agent" : page,
    ticketId: selectedId,
  });
  useSocketTickets(handleSocketChange, handleWorkspaceChange, authenticated);

  const announceWaitingAgent = useCallback(
    (request: WaitingAgentInput) => {
      const where = request.ticketId
        ? `VK-${request.ticketId}`
        : request.conversationTitle || "an agent";
      toast.warning(
        request.kind === "approval"
          ? `${where} needs your approval`
          : `${where} is waiting for you`,
        {
          id: `agent-waiting-${request.sessionId}-${request.requestId}`,
          description: request.sensitive
            ? "The agent asked for something sensitive."
            : request.prompt.slice(0, 160),
          duration: 20_000,
          action: {
            label: "Open agent",
            onClick: () =>
              openAgentConversation(request.conversationId, request.ticketId),
          },
        },
      );
    },
    [openAgentConversation],
  );

  const { waiting: waitingAgents } = useWaitingAgents(
    authenticated,
    announceWaitingAgent,
  );

  // The agent is one keystroke away, the way an editor opens its assistant panel.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        !event.shiftKey ||
        event.key.toLowerCase() !== "a"
      )
        return;
      event.preventDefault();
      toggleAgent(!agentOpen);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [agentOpen, toggleAgent]);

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

  // Who is signed in, which decides what the interface offers. Only asked once there is a session to ask about.
  const authenticatedNow = Boolean(securityStatus?.authenticated);
  useEffect(() => {
    if (!authenticatedNow) return;
    api
      .identity()
      .then(setIdentity)
      .catch(() =>
        setIdentity({ member: null, role: "owner", lanEnabled: false }),
      );
  }, [authenticatedNow]);

  useEffect(() => {
    const handleUnauthorized = () =>
      setSecurityStatus((value) =>
        value
          ? { ...value, authenticated: false, authenticationRequired: true }
          : value,
      );
    window.addEventListener("vibe-kanban:unauthorized", handleUnauthorized);
    return () =>
      window.removeEventListener(
        "vibe-kanban:unauthorized",
        handleUnauthorized,
      );
  }, []);

  useEffect(() => {
    if (authenticated) refreshAll();
  }, [authenticated, refreshAll]);

  useEffect(() => {
    if (!authenticated) return;
    let cancelled = false;
    api
      .gatewayRegistry()
      .then((registry) => {
        if (cancelled) return;
        setAgentReady(
          registry.providers.some(
            (provider) =>
              provider.enabled && provider.health.status !== "unavailable",
          ),
        );
      })
      .catch(() => {
        if (!cancelled) setAgentReady(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authenticated, page]);

  useEffect(() => {
    const onOpenAgent = (event: Event) =>
      openAgentAt(
        (event as CustomEvent<{ href: string }>).detail?.href || "/agent",
      );
    window.addEventListener(AGENT_DRAWER_EVENT, onOpenAgent);
    return () => window.removeEventListener(AGENT_DRAWER_EVENT, onOpenAgent);
  }, [openAgentAt]);

  useEffect(() => {
    const onOpen = (event: Event) =>
      openCowork(
        (event as CustomEvent<{ ticketId: number }>).detail?.ticketId || 0,
      );
    window.addEventListener(COWORK_DRAWER_EVENT, onOpen);
    return () => window.removeEventListener(COWORK_DRAWER_EVENT, onOpen);
  }, [openCowork]);

  // The toggle follows the ticket you are on, so it appears exactly when there is something behind it.
  useEffect(() => {
    if (!authenticated || !selectedId) {
      setCoworkers(0);
      return;
    }
    let cancelled = false;
    api
      .ticketCowork(selectedId)
      .then((links) => {
        if (cancelled) return;
        setCoworkers(links.filter((link) => link.live).length);
        if (links.some((link) => link.live)) setCoworkTicketId(selectedId);
      })
      .catch(() => {
        if (!cancelled) setCoworkers(0);
      });
    return () => {
      cancelled = true;
    };
  }, [authenticated, selectedId, workspaceVersion]);

  useEffect(() => {
    const onPopState = () => {
      setSelectedId(selectedIdFromPath());
      setPage(pageFromPath());
      setSettingsTab(settingsTabFromPath());
      setAgentOpen(window.location.pathname === "/agent");
      setCoworkOpen(window.location.pathname === "/cowork");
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

  // A phrase, rather than a word, is usually someone describing what they mean: worth asking the index about.
  useEffect(() => {
    const phrase = query.trim();
    if (phrase.length < 8) {
      setSemantic(new Set());
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .semanticSearch(phrase, 12)
        .then((value) => {
          if (!cancelled)
            setSemantic(
              new Set(
                value.available
                  ? value.matches
                      .filter((match) => match.score >= 0.55)
                      .map((match) => match.ticketId)
                  : [],
              ),
            );
        })
        .catch(() => {
          if (!cancelled) setSemantic(new Set());
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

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
      // What the words miss, meaning can still find.
      if (
        normalizedQuery &&
        !haystack.includes(normalizedQuery) &&
        !semantic.has(ticket.id)
      )
        return false;
      if (typesSelected.length && !typesSelected.includes(ticket.type))
        return false;
      if (
        kindsSelected.length &&
        (!ticket.kind || !kindsSelected.includes(ticket.kind))
      )
        return false;
      if (statusesSelected.length && !statusesSelected.includes(ticket.status))
        return false;
      if (reviewsSelected.length) {
        const reviewState: ReviewFilter = ticket.user_reviewed
          ? "approved"
          : "pending";
        if (!reviewsSelected.includes(reviewState)) return false;
      }
      return true;
    });
  }, [
    collection.tickets,
    kindsSelected,
    query,
    reviewsSelected,
    semantic,
    statusesSelected,
    typesSelected,
  ]);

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
    async (id: number, data: Record<string, FormDataEntryValue | string>) => {
      try {
        await api.updateTicket(id, data);
        await refreshAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Save failed");
      }
    },
    [refreshAll],
  );

  const deleteTicket = useCallback(
    async (id: number) => {
      const childCount = collection.tickets.filter(
        (item) => item.parent_id === id,
      ).length;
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

  const navClass = (active: boolean) =>
    cn(
      "h-8 shrink-0 gap-1.5 px-2.5 text-muted-foreground",
      active && "bg-accent text-foreground",
    );

  // Opening an invite link is the one thing a person does before they have a session of any kind.
  if (window.location.pathname === "/join")
    return (
      <JoinPage
        token={new URLSearchParams(window.location.search).get("t") || ""}
      />
    );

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
        onAuthenticated={() => {
          // The socket was refused before there was a password to give; it can be had now.
          reconnectSocket();
          setSecurityStatus((value) =>
            value
              ? { ...value, authenticated: true, authenticationRequired: false }
              : value,
          );
        }}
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
              <span className="block truncate text-sm font-semibold leading-tight">
                Vibe Kanban
              </span>
              <span className="block truncate text-[11px] leading-tight text-muted-foreground">
                Agent tickets · plans · trace
              </span>
            </span>
          </button>
          <nav
            className="ml-2 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] sm:ml-3 [&::-webkit-scrollbar]:hidden"
            aria-label="Pages"
          >
            <Button
              variant="ghost"
              size="sm"
              className={navClass(page === "board")}
              onClick={backToBoard}
            >
              <KanbanSquareIcon /> Board
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Activity"
              className={navClass(page === "activity")}
              onClick={openActivity}
            >
              <HistoryIcon /> <span className="max-lg:hidden">Activity</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Instructions"
              className={navClass(page === "instructions")}
              onClick={openInstructions}
            >
              <ScrollTextIcon />{" "}
              <span className="max-lg:hidden">Instructions</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Skills"
              className={navClass(page === "skills")}
              onClick={openSkills}
            >
              <BlocksIcon /> <span className="max-lg:hidden">Skills</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Workflows"
              className={navClass(page === "workflow")}
              onClick={openWorkflow}
            >
              <WorkflowIcon /> <span className="max-lg:hidden">Workflows</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Operations"
              className={navClass(page === "operations")}
              onClick={openOperations}
            >
              <GaugeIcon /> <span className="max-xl:hidden">Operations</span>
            </Button>
            {isOwner ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label="Settings"
                className={navClass(page === "settings")}
                onClick={() => openSettings()}
              >
                <SettingsIcon /> <span className="max-xl:hidden">Settings</span>
              </Button>
            ) : null}
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <RemoteBadge identity={identity} />
            <PresenceBar members={present} selfId={identity?.member?.id} />
            <MentionBell
              enabled={Boolean(identity?.member)}
              onOpenTicket={openTicket}
            />
            <CoWorkInbox
              enabled={identity?.role === "owner"}
              onOpenTicket={openTicket}
            />
            {coworkers ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={coworkOpen ? "secondary" : "ghost"}
                    size="icon"
                    aria-label={`Co-work (${coworkers} workspace${coworkers === 1 ? "" : "s"})`}
                    aria-pressed={coworkOpen}
                    className="relative"
                    onClick={() =>
                      coworkOpen ? setCoworkOpen(false) : openCowork(selectedId || 0)
                    }
                  >
                    <UsersIcon />
                    <span className="absolute -top-0.5 -right-0.5 grid size-4 place-items-center rounded-full bg-sky-500 text-[10px] font-semibold text-white tabular-nums">
                      {coworkers}
                    </span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  Co-working this with{" "}
                  {coworkers === 1 ? "another workspace" : `${coworkers} workspaces`}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {agentReady ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={agentOpen ? "secondary" : "ghost"}
                    size="icon"
                    aria-label={
                      waitingAgents.length
                        ? `Agent (${waitingAgents.length} waiting)`
                        : "Agent"
                    }
                    aria-pressed={agentOpen}
                    className="relative"
                    onClick={() => toggleAgent(!agentOpen)}
                  >
                    <BotIcon />
                    {waitingAgents.length ? (
                      <span className="absolute -top-0.5 -right-0.5 grid size-4 place-items-center rounded-full bg-amber-500 text-[10px] font-semibold text-white tabular-nums">
                        {waitingAgents.length > 9 ? "9+" : waitingAgents.length}
                      </span>
                    ) : null}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {waitingAgents.length
                    ? `${waitingAgents.length} agent${waitingAgents.length === 1 ? "" : "s"} waiting for you`
                    : "Agent"}{" "}
                  ·{" "}
                  {navigator.platform.includes("Mac") ? "⌘⇧A" : "Ctrl+Shift+A"}
                </TooltipContent>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Refresh"
                  onClick={refreshAll}
                  disabled={refreshing}
                >
                  <RotateCwIcon className={cn(refreshing && "animate-spin")} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Refresh</TooltipContent>
            </Tooltip>
            <ThemeToggle />
            <Button
              size="sm"
              className="ml-1"
              onClick={() => setComposerOpen(true)}
            >
              <PlusIcon /> <span className="max-sm:hidden">New ticket</span>
            </Button>
          </div>
        </div>
      </header>

      <div className="flex w-full items-start">
        <main
          className="mx-auto min-w-0 flex-1 px-4 pt-5 pb-10 sm:px-6"
          style={{ maxWidth: agentOpen ? undefined : 1800 }}
        >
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

          <AgentReloadBanner
            refreshKey={workspaceVersion}
            onOpenSkills={openSkills}
            onOpenWorkflows={openWorkflow}
          />

          {page === "activity" ? (
            <ActivityPage
              events={activity}
              hasMore={activityHasMore}
              loading={activityLoading}
              onLoadMore={loadMoreActivity}
              onBack={backToBoard}
              onOpen={openTicket}
            />
          ) : page === "operations" ? (
            <OperationsPage
              onBack={backToBoard}
              onError={setError}
              onOpenLimits={() => openSettings("limits")}
            />
          ) : page === "instructions" ? (
            <InstructionsPage
              refreshKey={workspaceVersion}
              onBack={backToBoard}
              onError={setError}
            />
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
              <SkillsPage
                refreshKey={workspaceVersion}
                onBack={backToBoard}
                onOpen={openSkill}
                onError={setError}
              />
            )
          ) : page === "settings" ? (
            !isOwner ? (
              // Settings belongs to whoever runs the workspace. Saying so beats a page that never finishes loading.
              <Card className="mx-auto mt-10 max-w-md gap-2 px-6 py-8 text-center">
                <strong className="text-sm font-semibold">
                  Settings belongs to the workspace owner
                </strong>
                <p className="m-0 text-sm text-muted-foreground">
                  Providers, credentials, and network access are theirs to
                  change. Everything else here is yours.
                </p>
                <Button
                  className="mx-auto mt-2 w-fit"
                  variant="outline"
                  onClick={backToBoard}
                >
                  Back to the board
                </Button>
              </Card>
            ) : (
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
            )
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
                present={present}
                selfId={identity?.member?.id}
                isOwner={isOwner}
              />
            ) : (
              <DetailSkeleton />
            )
          ) : (
            <>
              <Summary
                tickets={filteredTickets}
                statuses={collection.statuses}
              />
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
                onView={setBoardView}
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
                <HierarchyPage
                  tickets={filteredTickets}
                  allTickets={collection.tickets}
                  onOpen={openTicket}
                />
              ) : (
                <MindMapPage tickets={filteredTickets} onOpen={openTicket} />
              )}
            </>
          )}
        </main>

        <CoWorkPanelDrawer
          open={coworkOpen}
          ticketId={coworkTicketId}
          width={coworkWidth}
          onWidth={setCoworkWidth}
          onClose={() => setCoworkOpen(false)}
          onError={setError}
          selfId={identity?.member?.id}
          isOwner={isOwner}
        />
        <AgentPanel
          open={agentOpen}
          sessionKey={agentKey}
          width={agentWidth}
          onWidth={setAgentWidth}
          onClose={() => toggleAgent(false)}
          onError={setError}
          selfId={identity?.member?.id}
          isOwner={isOwner}
        />
      </div>
      <FloatingPlanStepper
        ticket={monitoredTicket}
        gutter={agentOpen ? agentWidth : 0}
        onOpen={(id) => {
          dismissedProgress.current = null;
          openTicket(id);
        }}
        onClose={() => {
          dismissedProgress.current = monitoredTicket?.id ?? null;
          setMonitoredTicket(null);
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
