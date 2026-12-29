import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { RotateCwIcon } from "lucide-react";
import { toast } from "sonner";
import { FloatingPlanStepper } from "@/components/FloatingPlanStepper";
import { Button } from "@/components/ui/button";
import { LoginPage } from "@/components/LoginPage";
import { useSocketTickets } from "@/hooks/useSocketTickets";
import { api } from "@/lib/api";
import { eventLabel, eventSummary, eventTone } from "@/lib/events";
import { formatKind, formatType, ticketCode } from "@/lib/format";
import { monitorProgress, refreshMonitored, stopMonitoring } from "@/lib/progress-monitors";
import type { SecurityStatus, WorkspaceChangeEvent } from "@/types/workspace";
import type { TicketChangeEvent, TicketCollection, TicketDetail, TicketStatus } from "@/types/kanban";

const TicketComposer = lazy(() =>
  import("@/components/TicketComposer").then(({ TicketComposer }) => ({ default: TicketComposer })),
);

const REFRESH_DEBOUNCE_MS = 150;

const defaultCollection: TicketCollection = {
  statuses: ["open", "ready_to_implement", "in_progress", "in_review", "ready_to_deliver", "closed", "hold", "cancelled"],
  types: ["group", "feature", "task", "requirement", "decision", "evidence"],
  kinds: ["feature", "bugfix", "refactor", "chore", "docs", "test"],
  tickets: [],
};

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

export interface WorkspaceState {
  securityStatus: SecurityStatus;
  collection: TicketCollection;
  workspaceVersion: number;
  ticketRevision: number;
  error: string | null;
  refreshing: boolean;
}

export interface WorkspaceActions {
  setError: (message: string | null) => void;
  refreshTickets: () => Promise<void>;
  refreshAll: () => Promise<void>;
  runAction: (id: number, action: string, body?: Record<string, unknown>) => Promise<void>;
  moveTicket: (id: number, nextStatus: TicketStatus) => Promise<void>;
  createTicket: (data: Record<string, FormDataEntryValue>) => Promise<void>;
  saveTicket: (id: number, data: Record<string, FormDataEntryValue | string>) => Promise<boolean>;
  deleteTicket: (id: number) => Promise<void>;
  openComposer: () => void;
  closeComposer: () => void;
}

interface WorkspaceOverlayState {
  composerOpen: boolean;
  monitoredTickets: TicketDetail[];
  dismissMonitor: (id: number) => void;
}

const WorkspaceStateContext = createContext<WorkspaceState | null>(null);
const WorkspaceActionsContext = createContext<WorkspaceActions | null>(null);
const WorkspaceOverlayContext = createContext<WorkspaceOverlayState | null>(null);

export function useWorkspaceState(): WorkspaceState {
  const value = useContext(WorkspaceStateContext);
  if (!value) throw new Error("useWorkspaceState must be used inside WorkspaceProvider");
  return value;
}

export function useWorkspaceActions(): WorkspaceActions {
  const value = useContext(WorkspaceActionsContext);
  if (!value) throw new Error("useWorkspaceActions must be used inside WorkspaceProvider");
  return value;
}

export function WorkspaceOverlays() {
  const overlay = useContext(WorkspaceOverlayContext);
  const { collection } = useWorkspaceState();
  const { closeComposer, createTicket } = useWorkspaceActions();
  const navigate = useNavigate();

  if (!overlay) return null;

  return (
    <>
      <FloatingPlanStepper
        tickets={overlay.monitoredTickets}
        gutter={0}
        onOpen={(id) => {
          overlay.dismissMonitor(id);
          void navigate({ to: "/tickets/$ticketId", params: { ticketId: String(id) } });
        }}
        onClose={(id) => overlay.dismissMonitor(id)}
      />
      {overlay.composerOpen ? (
        <Suspense fallback={null}>
          <TicketComposer
            open={overlay.composerOpen}
            onOpenChange={(open) => {
              if (!open) closeComposer();
            }}
            types={collection.types}
            kinds={collection.kinds}
            tickets={collection.tickets}
            onCreate={createTicket}
          />
        </Suspense>
      ) : null}
    </>
  );
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const pathnameRef = useRef(pathname);

  const [securityStatus, setSecurityStatus] = useState<SecurityStatus | null>(null);
  const [collection, setCollection] = useState<TicketCollection>(defaultCollection);
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const [ticketRevision, setTicketRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [monitoredTickets, setMonitoredTickets] = useState<TicketDetail[]>([]);

  const collectionRef = useRef(collection);
  const monitoredIdsRef = useRef<Set<number>>(new Set());
  const dismissedProgressRef = useRef<Set<number>>(new Set());
  const refreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    collectionRef.current = collection;
  }, [collection]);

  useEffect(() => {
    monitoredIdsRef.current = new Set(monitoredTickets.map((item) => item.id));
  }, [monitoredTickets]);

  const refreshTickets = useCallback(async () => {
    try {
      setCollection(await api.tickets());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tickets");
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      // Bump ticketRevision so active routes refresh concurrently instead of waterfalling.
      setTicketRevision((value) => value + 1);
      if (pathnameRef.current === "/instructions") {
        setWorkspaceVersion((value) => value + 1);
      }
      await refreshTickets();
    } finally {
      setRefreshing(false);
    }
  }, [refreshTickets]);

  const refreshAllRef = useRef(refreshAll);
  useEffect(() => {
    refreshAllRef.current = refreshAll;
  }, [refreshAll]);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      void refreshAllRef.current();
    }, REFRESH_DEBOUNCE_MS);
  }, []);

  const openTicketById = useCallback(
    (id: number) => {
      void navigate({ to: "/tickets/$ticketId", params: { ticketId: String(id) } });
    },
    [navigate],
  );

  const socketTicketHandlerRef = useRef<(event: TicketChangeEvent) => void>(() => {});
  const socketWorkspaceHandlerRef = useRef<(event: WorkspaceChangeEvent) => void>(() => {});

  useEffect(() => {
    socketTicketHandlerRef.current = (event: TicketChangeEvent) => {
      notify(event, openTicketById);
      if (
        event.type === "ticket.progress_logged" &&
        event.payload.step_status &&
        !dismissedProgressRef.current.has(event.ticket_id)
      ) {
        api
          .ticket(event.ticket_id)
          .then((ticket) => setMonitoredTickets((current) => monitorProgress(current, ticket)))
          .catch(() => undefined);
      } else if (monitoredIdsRef.current.has(event.ticket_id)) {
        api
          .ticket(event.ticket_id)
          .then((ticket) => setMonitoredTickets((current) => refreshMonitored(current, ticket)))
          .catch(() => setMonitoredTickets((current) => stopMonitoring(current, event.ticket_id)));
      }
      if (event.type === "ticket.deleted" && pathnameRef.current === `/tickets/${event.ticket_id}`) {
        void navigate({ to: "/" });
      }
      if (event.type === "ticket.implementation_started" || event.type === "ticket.workspace_reloaded") {
        setWorkspaceVersion((value) => value + 1);
      }
      scheduleRefresh();
    };
  }, [navigate, openTicketById, scheduleRefresh]);

  useEffect(() => {
    socketWorkspaceHandlerRef.current = (event: WorkspaceChangeEvent) => {
      setWorkspaceVersion((value) => value + 1);
      if (event.source !== "fs") return;
      const label =
        event.kind === "workflow"
          ? "Workflow changed on disk"
          : event.kind === "instructions"
            ? "Instructions changed on disk"
            : "Skills changed on disk";
      const action =
        event.kind === "workflow"
          ? { label: "Open workflow", onClick: () => void navigate({ to: "/workflows" }) }
          : event.kind === "instructions"
            ? { label: "Open instructions", onClick: () => void navigate({ to: "/instructions" }) }
            : { label: "Open skills", onClick: () => void navigate({ to: "/skills" }) };
      toast.info(label, {
        id: `workspace-${event.kind}`,
        description:
          event.kind === "instructions"
            ? "AGENTS.md or PROJECTS.md changed outside SDD Space."
            : "Edited by an agent, an editor, or a git checkout. Running tasks are told to reload on their next command.",
        action,
      });
    };
  }, [navigate]);

  const stableOnTicketChanged = useCallback((event: TicketChangeEvent) => {
    socketTicketHandlerRef.current(event);
  }, []);

  const stableOnWorkspaceChanged = useCallback((event: WorkspaceChangeEvent) => {
    socketWorkspaceHandlerRef.current(event);
  }, []);

  const authenticated = Boolean(securityStatus?.authenticated);
  useSocketTickets(stableOnTicketChanged, stableOnWorkspaceChanged, authenticated);

  const [connectionFailed, setConnectionFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api.securityStatus().then(
      (status) => {
        if (active) setSecurityStatus(status);
      },
      () => {
        if (active) setConnectionFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  useEffect(() => {
    const handleUnauthorized = () =>
      setSecurityStatus((value) => (value ? { ...value, authenticated: false, authenticationRequired: true } : value));
    window.addEventListener("sdd-space:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("sdd-space:unauthorized", handleUnauthorized);
  }, []);

  useEffect(() => {
    if (authenticated) void refreshTickets();
  }, [authenticated, refreshTickets]);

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
      const ticket = collectionRef.current.tickets.find((item) => item.id === id);
      if (!ticket || ticket.status === nextStatus) return;
      try {
        await api.moveTicket(id, nextStatus);
        await refreshAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Move failed");
      }
    },
    [refreshAll],
  );

  const createTicket = useCallback(
    async (data: Record<string, FormDataEntryValue>) => {
      try {
        const ticket = await api.createTicket(data);
        setComposerOpen(false);
        openTicketById(ticket.id);
        await refreshAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Create failed");
      }
    },
    [openTicketById, refreshAll],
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
      const childCount = collectionRef.current.tickets.filter((item) => item.parent_id === id).length;
      try {
        await api.deleteTicket(id, childCount > 0);
        if (pathnameRef.current === `/tickets/${id}`) {
          void navigate({ to: "/" });
        }
        await refreshTickets();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Delete failed");
      }
    },
    [navigate, refreshTickets],
  );

  const openComposer = useCallback(() => setComposerOpen(true), []);
  const closeComposer = useCallback(() => setComposerOpen(false), []);
  const dismissMonitor = useCallback((id: number) => {
    dismissedProgressRef.current.add(id);
    setMonitoredTickets((current) => stopMonitoring(current, id));
  }, []);

  const actionsValue = useMemo<WorkspaceActions>(
    () => ({
      setError,
      refreshTickets,
      refreshAll,
      runAction,
      moveTicket,
      createTicket,
      saveTicket,
      deleteTicket,
      openComposer,
      closeComposer,
    }),
    [
      closeComposer,
      createTicket,
      deleteTicket,
      moveTicket,
      openComposer,
      refreshAll,
      refreshTickets,
      runAction,
      saveTicket,
    ],
  );

  const overlayValue = useMemo<WorkspaceOverlayState>(
    () => ({ composerOpen, monitoredTickets, dismissMonitor }),
    [composerOpen, dismissMonitor, monitoredTickets],
  );

  if (!securityStatus && connectionFailed) {
    return (
      <main className="grid min-h-screen place-content-center justify-items-center gap-4 px-6 text-center">
        <h1 className="text-xl font-semibold">Workspace unavailable</h1>
        <p role="alert" className="text-sm text-muted-foreground">
          Cannot reach the workspace API. Check that the SDD Space server is running, then retry.
        </p>
        <Button
          onClick={() => {
            setConnectionFailed(false);
            setAttempt((value) => value + 1);
          }}
        >
          <RotateCwIcon /> Retry
        </Button>
      </main>
    );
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

  const stateValue: WorkspaceState = {
    securityStatus,
    collection,
    workspaceVersion,
    ticketRevision,
    error,
    refreshing,
  };

  return (
    <WorkspaceActionsContext.Provider value={actionsValue}>
      <WorkspaceStateContext.Provider value={stateValue}>
        <WorkspaceOverlayContext.Provider value={overlayValue}>{children}</WorkspaceOverlayContext.Provider>
      </WorkspaceStateContext.Provider>
    </WorkspaceActionsContext.Provider>
  );
}
