import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { acquireSocket } from "../lib/socket";
import {
  BotIcon,
  CircleStopIcon,
  RotateCcwIcon,
  SettingsIcon,
  TicketIcon,
  TriangleAlertIcon,
  UsersIcon,
} from "lucide-react";
import { api } from "../lib/api";
import type { TicketListItem } from "../types/kanban";
import type { TicketCowork } from "../types/workspace";
import type {
  GatewayConversation,
  GatewayHistory,
  GatewayInputRequest,
  GatewayRegistry,
  GatewayRoutingPolicy,
  GatewayRunEvent,
  GatewayRuntime,
  GatewayWorkspace,
} from "../types/gateway";
import { AgentComposer } from "./AgentComposer";
import { SessionControlBanner, useSessionControl } from "./SessionControl";
import { AgentTranscript } from "./AgentTranscript";
import { ConversationPicker } from "./ConversationPicker";
import { useWaitingAgents } from "../hooks/useWaitingAgents";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  activeConsoleRun,
  applyConsoleEvent,
  buildTicketAgentPrompt,
  consoleRunAction,
  consoleSuggestions,
  consoleTranscript,
  coworkTranscriptItems,
  consoleUsage,
  resolveConsoleTarget,
  resumableConsoleRun,
} from "./agent-console-model";

type PermissionMode = GatewayWorkspace["permissionMode"];
type NetworkMode = GatewayWorkspace["networkMode"];
type ApprovalMode = GatewayWorkspace["approvalMode"];
type ReasoningEffort = GatewayWorkspace["reasoningEffort"];

const PERMISSION_TONE: Record<string, string> = {
  "read-only": "sky",
  "workspace-write": "amber",
  "full-workspace": "rose",
};
// Events that change what the composer must offer, so they are worth a round trip.
const RELOAD_ON = new Set([
  "input.requested",
  "input.cancelled",
  "run.error",
  "runtime.terminal",
  "runtime.resume",
]);

export function AgentConsole({
  onError,
  action,
  selfId,
  isOwner = true,
}: {
  onError: (message: string) => void;
  action?: React.ReactNode;
  /** The signed-in person, so the console knows whether the session in front of them is theirs to steer. */
  selfId?: string | null;
  isOwner?: boolean;
}) {
  const params = new URLSearchParams(window.location.search);
  const [tickets, setTickets] = useState<TicketListItem[]>([]);
  const [ticketId, setTicketId] = useState(Number(params.get("ticket")) || 0);
  const [includeTicketContext, setIncludeTicketContext] = useState(
    Boolean(Number(params.get("ticket"))),
  );
  const [conversations, setConversations] = useState<GatewayConversation[]>([]);
  const [conversationId, setConversationId] = useState(
    params.get("conversation") || "",
  );
  const [history, setHistory] = useState<GatewayHistory | null>(null);
  const [runtimes, setRuntimes] = useState<GatewayRuntime[]>([]);
  const [registry, setRegistry] = useState<GatewayRegistry | null>(null);
  const [policies, setPolicies] = useState<GatewayRoutingPolicy[]>([]);
  const [runtimeId, setRuntimeId] = useState("codex");
  const [route, setRoute] = useState("");
  const [workspace, setWorkspace] = useState(".");
  const [permissionMode, setPermissionMode] =
    useState<PermissionMode>("workspace-write");
  const [networkMode, setNetworkMode] = useState<NetworkMode>("enabled");
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>("on-request");
  const [reasoningEffort, setReasoningEffort] =
    useState<ReasoningEffort>("medium");
  const [webSearch, setWebSearch] = useState(false);
  const [pending, setPending] = useState<GatewayInputRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const liveRun = useRef<string | null>(null);
  const reconcile = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [
        conversationItems,
        runtimeItems,
        gatewayRegistry,
        policyItems,
        ticketCollection,
      ] = await Promise.all([
        api.conversations(),
        api.gatewayRuntimes(),
        api.gatewayRegistry(),
        api.gatewayPolicies(),
        api.tickets(),
      ]);
      // A conversation the workspace opened to ask a model something is not one you are having: it stays out of the picker.
      setConversations(
        conversationItems.filter(
          (item) =>
            item.agentRuns === undefined ||
            item.agentRuns > 0 ||
            item.id === conversationId,
        ),
      );
      setRuntimes(runtimeItems);
      setRegistry(gatewayRegistry);
      setPolicies(policyItems);
      setTickets(
        ticketCollection.tickets.filter((item) => item.type === "task"),
      );
      setRuntimeId((current) =>
        runtimeItems.some((item) => item.id === current && item.available)
          ? current
          : runtimeItems.find((item) => item.available)?.id || current,
      );
      setRoute(
        (current) =>
          current ||
          policyItems.find((item) => item.enabled)?.id ||
          gatewayRegistry.routes.find((item) => item.enabled)?.id ||
          gatewayRegistry.models.find((item) => item.enabled)?.id ||
          "",
      );
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Failed to load agent console",
      );
    }
  }, [conversationId, onError, ticketId]);

  const refreshHistory = useCallback(
    async (id = conversationId) => {
      if (!id) return;
      try {
        const value = await api.conversationHistory(id);
        setHistory(value);
        const active = activeConsoleRun(value);
        const latest = active || resumableConsoleRun(value);
        liveRun.current = active?.id || null;
        setPending(
          active?.session
            ? await api.pendingAgentInputs(active.session.id)
            : [],
        );
        if (latest?.session) {
          const selected = await api.gatewayWorkspace(
            latest.session.workspaceId,
          );
          setWorkspace(selected.root);
          setPermissionMode(selected.permissionMode);
          setNetworkMode(selected.networkMode);
          setReasoningEffort(selected.reasoningEffort || "medium");
          setWebSearch(Boolean(selected.webSearch));
          setApprovalMode(selected.approvalMode);
        }
      } catch (error) {
        onError(
          error instanceof Error
            ? error.message
            : "Failed to load conversation",
        );
      }
    },
    [conversationId, onError],
  );

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (conversationId) void refreshHistory(conversationId);
  }, [conversationId, refreshHistory]);

  // Streamed events are applied where they land. A full reload is kept for the moments that change what you can do.
  useEffect(() => {
    const { socket, release } = acquireSocket();
    // An answer arrives token by token. Applying each one on its own would rebuild the conversation dozens of times a
    // second, so a burst is collected and applied in one pass, one frame later.
    let queue: GatewayRunEvent[] = [];
    let timer: number | null = null;
    const flush = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      const batch = queue;
      queue = [];
      if (!batch.length) return;
      let reload = false;
      setHistory((current) => {
        let next = current;
        for (const event of batch) {
          const applied = applyConsoleEvent(next, event);
          if (applied) next = applied;
          else reload = true;
          if (RELOAD_ON.has(event.type)) reload = true;
        }
        return next;
      });
      if (reload) {
        if (reconcile.current) window.clearTimeout(reconcile.current);
        reconcile.current = window.setTimeout(() => void refreshHistory(), 150);
      }
    };
    const onEvent = (event: GatewayRunEvent) => {
      if (event.runId !== liveRun.current) return;
      queue.push(event);
      // A timer rather than an animation frame: a background tab stops painting, and a streamed answer still has to land.
      if (queue.length >= 200) flush();
      else if (timer === null) timer = window.setTimeout(flush, 80);
    };
    const catchUp = () => {
      setConnected(true);
      if (liveRun.current)
        socket.emit(
          "gateway:catch-up",
          { runId: liveRun.current, after: 0 },
          () => void refreshHistory(),
        );
    };
    const onDisconnect = () => setConnected(false);
    setConnected(socket.connected);
    socket.on("connect", catchUp);
    socket.on("disconnect", onDisconnect);
    socket.on("gateway:event", onEvent);
    return () => {
      if (reconcile.current) window.clearTimeout(reconcile.current);
      if (timer !== null) window.clearTimeout(timer);
      socket.off("connect", catchUp);
      socket.off("disconnect", onDisconnect);
      socket.off("gateway:event", onEvent);
      release();
    };
  }, [refreshHistory]);

  const active = useMemo(() => activeConsoleRun(history), [history]);
  const resumable = useMemo(() => resumableConsoleRun(history), [history]);
  /**
   * The other side of a co-worked ticket, in this window rather than on another tab.
   *
   * Co-work is agent-first: two agents on two machines, each with its own providers and its own checkout. What
   * stops them doing the same work twice is each knowing what the other has established — and that has to be
   * where the work is happening, which is here.
   */
  const [coworkLinks, setCoworkLinks] = useState<TicketCowork[]>([]);
  const loadCowork = useCallback(async () => {
    if (!ticketId) {
      setCoworkLinks([]);
      return;
    }
    try {
      setCoworkLinks((await api.ticketCowork(ticketId)).filter((l) => l.live));
    } catch {
      /* A ticket nobody is co-working simply has none. */
    }
  }, [ticketId]);

  useEffect(() => {
    loadCowork();
  }, [loadCowork]);

  useEffect(() => {
    if (!ticketId) return;
    const handle = acquireSocket();
    const onCowork = (payload: { ticketId?: number | null }) => {
      if (!payload?.ticketId || payload.ticketId === ticketId) loadCowork();
    };
    handle.socket.on("cowork:message", onCowork);
    handle.socket.on("cowork:changed", onCowork);
    return () => {
      handle.socket.off("cowork:message", onCowork);
      handle.socket.off("cowork:changed", onCowork);
      handle.release();
    };
  }, [ticketId, loadCowork]);

  /** What the other side is doing, as the agent needs it — the same shape the dispatched path builds. */
  const coworkSnapshot = () =>
    coworkLinks.length
      ? {
          coWork: {
            yourPart:
              coworkLinks.find((link) => link.direction === "received")?.part ||
              null,
            with: coworkLinks.map((link) => ({
              workspace: link.peerName,
              code: link.peerCode,
              theirPart: link.direction === "sent" ? link.part : null,
              status: link.status,
              answering: link.online,
              said: (link.messages || []).slice(-20).map((message) => ({
                from:
                  message.origin === "ours" ? "this workspace" : link.peerName,
                kind: message.kind,
                author: message.author,
                text: message.body.slice(0, 2000),
                at: message.createdAt,
              })),
            })),
          },
        }
      : {};

  const transcript = useMemo(() => {
    const own = consoleTranscript(history);
    if (!coworkLinks.length) return own;
    // Merged by time, so their agent's turn lands where it happened relative to yours.
    return [...own, ...coworkTranscriptItems(coworkLinks)].sort((a, b) =>
      a.at === b.at ? 0 : a.at < b.at ? -1 : 1,
    );
  }, [history, coworkLinks]);
  const usage = useMemo(() => consoleUsage(history), [history]);
  // A loaded conversation describes itself: show the runtime that ran it, not whatever the picker defaults to.
  const shownRuntimeId = active?.runtimeId || resumable?.runtimeId || runtimeId;
  const runtime = runtimes.find((item) => item.id === runtimeId);
  const shownRuntime = runtimes.find((item) => item.id === shownRuntimeId);
  const waiting = active?.status === "waiting_for_input" || pending.length > 0;

  const start = async (text: string) => {
    if (!text.trim() || !runtimeId) return;
    setBusy(true);
    try {
      const policy = policies.find((item) => item.id === route);
      const alias = registry?.routes.find((item) => item.id === route);
      const selection = policy
        ? { id: route, kind: "policy" as const }
        : alias
          ? { id: route, kind: "route" as const, modelId: alias.modelId }
          : route
            ? { id: route, kind: "model" as const }
            : { id: "", kind: "default" as const };
      const target = await resolveConsoleTarget(
        runtimeId,
        selection,
        (policyId) => api.previewGatewayRoute({ policyId }),
      );
      const ticket =
        includeTicketContext && ticketId ? await api.ticket(ticketId) : null;
      let id = conversationId;
      if (!id) {
        const created = await api.createConversation({
          title: text.trim().slice(0, 72),
          ticketId: ticketId || undefined,
        });
        id = created.id;
        setConversationId(id);
      }
      const selected = await api.selectGatewayWorkspace({
        root: workspace,
        permissionMode,
        networkMode,
        approvalMode,
        reasoningEffort,
        webSearch,
      });
      const run = await api.startGatewayRun({
        conversationId: id,
        kind: "agent",
        ticketId: ticketId || undefined,
        runtimeId: target.runtimeId,
        modelId: target.modelId,
        routeId: target.routeId,
        idempotencyKey: crypto.randomUUID(),
        contextSnapshot: ticket
          ? {
              ticketId,
              title: ticket.title,
              specification: ticket.specification,
              executionPlan: ticket.execution_plan,
              source: "agent-console",
              ...coworkSnapshot(),
            }
          : { source: "agent-console", ...coworkSnapshot() },
      });
      if (target.decision)
        await api.appendGatewayRunEvent(run.id, "route.selected", {
          ...target.decision,
          policyId: target.policyId,
        });
      await api.appendMessage(id, {
        runId: run.id,
        role: "user",
        content: text,
      });
      const session = await api.startAgentSession({
        runId: run.id,
        runtimeId: target.runtimeId,
        workspaceId: selected.id,
      });
      liveRun.current = run.id;
      await api.launchGatewayRuntime(session.id, {
        prompt: buildTicketAgentPrompt(ticket, text, includeTicketContext),
        model: target.modelId,
      });
      await load();
      await refreshHistory(id);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Launch failed");
    } finally {
      setBusy(false);
    }
  };

  const answer = async (
    response: string | Record<string, unknown>,
    display: string,
  ) => {
    if (!active?.session || !history) return;
    setBusy(true);
    try {
      if (pending[0])
        await api.answerAgentInput(
          active.session.id,
          pending[0].requestId,
          response,
        );
      else await api.sendGatewayRuntimeInput(active.session.id, display);
      await api.appendMessage(history.conversation.id, {
        runId: active.id,
        role: "user",
        content: display,
      });
      await refreshHistory();
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "The reply may have been delivered; refresh before retrying",
      );
      await refreshHistory();
    } finally {
      setBusy(false);
    }
  };

  const send = async (text: string) => {
    if (active?.session) return answer(text, text);
    return start(text);
  };

  const stop = async () => {
    if (!active?.session) return;
    setBusy(true);
    try {
      await api.cancelGatewayRuntime(active.session.id);
      await refreshHistory();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Cancel failed");
    } finally {
      setBusy(false);
    }
  };

  const retry = async () => {
    if (!resumable?.session) return;
    setBusy(true);
    try {
      if (consoleRunAction(resumable.status) === "resume") {
        liveRun.current = resumable.id;
        await api.launchGatewayRuntime(resumable.session.id, {
          prompt: "Continue from the interrupted run.",
          model: resumable.modelId || undefined,
          resumeId: resumable.session.resumeId || undefined,
        });
      } else {
        const run = await api.retryGatewayRun(resumable.id, {
          idempotencyKey: crypto.randomUUID(),
        });
        const session = await api.startAgentSession({
          runId: run.id,
          runtimeId: resumable.runtimeId || runtimeId,
          workspaceId: resumable.session.workspaceId,
          resumeId: resumable.session.resumeId || undefined,
        });
        liveRun.current = run.id;
        await api.launchGatewayRuntime(session.id, {
          prompt: "Continue from the previous run.",
          model: resumable.modelId || undefined,
          resumeId: resumable.session.resumeId || undefined,
        });
      }
      await refreshHistory();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Retry failed");
    } finally {
      setBusy(false);
    }
  };

  // Turn-taking on the live session, so two people cannot talk into the same agent turn.
  const control = useSessionControl(active?.session?.id || null, selfId);

  // Which other conversations are blocked, so the picker says where the work is stuck.
  const { waiting: waitingAgents } = useWaitingAgents(true);
  const waitingConversations = useMemo(
    () => new Set(waitingAgents.map((item) => item.conversationId)),
    [waitingAgents],
  );

  // The composer asks for this only when someone names a file or attaches an image, so nothing is created up front.
  const resolveWorkspace = useCallback(async () => {
    const session = active?.session || resumable?.session;
    if (session?.workspaceId) return session.workspaceId;
    try {
      const selected = await api.selectGatewayWorkspace({
        root: workspace,
        permissionMode,
        networkMode,
        approvalMode,
        reasoningEffort,
        webSearch,
      });
      return selected.id;
    } catch {
      return null;
    }
  }, [
    active,
    resumable,
    workspace,
    permissionMode,
    networkMode,
    approvalMode,
    reasoningEffort,
    webSearch,
  ]);

  // What the agent offered as choices, so a question can be answered with a click rather than retyped.
  const suggestions = useMemo(
    () => consoleSuggestions(transcript, pending[0]),
    [transcript, pending],
  );

  // A provider with nothing to route to is a dead end: the run falls back to the agent's own configuration.
  const enabledProvider = registry?.providers.find((item) => item.enabled);
  const targetCount =
    policies.filter((item) => item.enabled).length +
    (registry?.routes.filter((item) => item.enabled).length || 0) +
    (registry?.models.filter((item) => item.enabled).length || 0);
  const unrouted = Boolean(enabledProvider) && targetCount === 0;

  const setting = (label: string, control: React.ReactNode) => (
    <div className="grid gap-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {control}
    </div>
  );

  const sessionSettings = (
    <div className="grid gap-3">
      <p className="m-0 text-[11px] text-muted-foreground">
        These apply to the next run. A running agent keeps the workspace it
        started with.
      </p>
      {setting(
        "Conversation",
        <Select
          value={conversationId || "new"}
          onValueChange={(value) => {
            setConversationId(value === "new" ? "" : value);
            setHistory(null);
            setPending([]);
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="new">New conversation</SelectItem>
            {conversations.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>,
      )}
      {setting(
        "Ticket",
        <Select
          value={ticketId ? String(ticketId) : "none"}
          onValueChange={(value) => {
            setTicketId(value === "none" ? 0 : Number(value));
            setConversationId("");
            setHistory(null);
          }}
          disabled={Boolean(active)}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Standalone session</SelectItem>
            {tickets.map((item) => (
              <SelectItem key={item.id} value={String(item.id)}>
                VK-{item.id} · {item.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>,
      )}
      {ticketId ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch
            checked={includeTicketContext}
            onCheckedChange={setIncludeTicketContext}
            disabled={Boolean(active)}
          />
          Attach the ticket's specification and plan to the first message
        </label>
      ) : null}
      {setting(
        "Runtime",
        <>
          <Select
            value={runtimeId}
            onValueChange={setRuntimeId}
            disabled={Boolean(active)}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {runtimes.map((item) => (
                <SelectItem
                  key={item.id}
                  value={item.id}
                  disabled={!item.available}
                >
                  {item.name}
                  {item.available ? ` · ${item.backend}` : " (unavailable)"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {runtime?.degradedReason ? (
            <span className="text-xs text-amber-600">
              {runtime.degradedReason}
            </span>
          ) : null}
        </>,
      )}
      {setting(
        "Model or policy",
        <Select
          value={route || "default"}
          onValueChange={(value) => setRoute(value === "default" ? "" : value)}
          disabled={Boolean(active)}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="default">
              {targetCount
                ? "Runtime default"
                : "Runtime default (no provider applied)"}
            </SelectItem>
            {policies
              .filter((item) => item.enabled)
              .map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  Policy · {item.name}
                </SelectItem>
              ))}
            {registry?.routes
              .filter((item) => item.enabled)
              .map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  Route · {item.name}
                </SelectItem>
              ))}
            {registry?.models
              .filter((item) => item.enabled)
              .map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  Model · {item.displayName}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>,
      )}
      {setting(
        "Reasoning effort",
        <Select
          value={reasoningEffort}
          onValueChange={(value) =>
            setReasoningEffort(value as ReasoningEffort)
          }
          disabled={Boolean(active)}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="low">Low · fastest</SelectItem>
            <SelectItem value="medium">Medium</SelectItem>
            <SelectItem value="high">High · deepest</SelectItem>
          </SelectContent>
        </Select>,
      )}
      {setting(
        "Web search",
        <Select
          value={webSearch ? "on" : "off"}
          onValueChange={(value) => setWebSearch(value === "on")}
          disabled={Boolean(active) || networkMode === "restricted"}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="off">Off</SelectItem>
            <SelectItem value="on">
              Allowed{networkMode === "restricted" ? " (needs network)" : ""}
            </SelectItem>
          </SelectContent>
        </Select>,
      )}
      {setting(
        "Workspace",
        <Input
          value={workspace}
          onChange={(event) => setWorkspace(event.target.value)}
          disabled={Boolean(active)}
          className="font-mono text-xs"
        />,
      )}
      {setting(
        "Workspace access",
        <Select
          value={permissionMode}
          onValueChange={(value) => setPermissionMode(value as PermissionMode)}
          disabled={Boolean(active)}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="read-only">Read only</SelectItem>
            <SelectItem value="workspace-write">Workspace write</SelectItem>
            <SelectItem value="full-workspace">Full workspace</SelectItem>
          </SelectContent>
        </Select>,
      )}
      {setting(
        "Network",
        <Select
          value={networkMode}
          onValueChange={(value) => setNetworkMode(value as NetworkMode)}
          disabled={Boolean(active)}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="restricted">Restricted</SelectItem>
            <SelectItem value="enabled">Enabled</SelectItem>
          </SelectContent>
        </Select>,
      )}
      {setting(
        "Approvals",
        <Select
          value={approvalMode}
          onValueChange={(value) => setApprovalMode(value as ApprovalMode)}
          disabled={Boolean(active)}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="untrusted">Ask for everything</SelectItem>
            <SelectItem value="on-failure">Ask on failure</SelectItem>
            <SelectItem value="on-request">Ask on request</SelectItem>
            <SelectItem value="never">Never ask</SelectItem>
          </SelectContent>
        </Select>,
      )}
      {permissionMode === "full-workspace" ? (
        <p className="m-0 rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-xs text-rose-700 dark:text-rose-300">
          The agent can read and change everything under {workspace}.
        </p>
      ) : null}
      {ticketId ? (
        <Button
          variant="outline"
          size="sm"
          className="justify-self-start"
          asChild
        >
          <a href={`/tickets/${ticketId}`}>
            <TicketIcon /> Open VK-{ticketId}
          </a>
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <header className="grid gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <BotIcon className="size-5 shrink-0 text-primary" />
          <span className="truncate text-base font-semibold tracking-tight">
            Agent
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {active ? (
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 border-destructive/40 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={stop}
                disabled={busy}
              >
                <CircleStopIcon className="size-3.5" /> Stop
              </Button>
            ) : null}
            {!active && resumable && consoleRunAction(resumable.status) ? (
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                onClick={retry}
                disabled={busy}
              >
                <RotateCcwIcon className="size-3.5" />{" "}
                {consoleRunAction(resumable.status) === "resume"
                  ? "Resume"
                  : "Retry"}
              </Button>
            ) : null}
            <ConversationPicker
              align="end"
              compact
              conversations={conversations}
              current={conversationId}
              title={history?.conversation.title || "New conversation"}
              waiting={waitingConversations}
              onSelect={(id) => {
                const chosen = conversations.find((item) => item.id === id);
                setConversationId(id);
                setTicketId(chosen?.ticketId || 0);
                setHistory(null);
                setPending([]);
              }}
              onCreate={() => {
                setConversationId("");
                setHistory(null);
                setPending([]);
              }}
            />
            {action}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={connected ? "emerald" : "amber"}>
            {connected ? "Live" : "Reconnecting"}
          </Badge>
          {active ? (
            <Badge tone={waiting ? "amber" : "violet"}>
              {waiting ? "Waiting for you" : active.status}
            </Badge>
          ) : null}
          <Badge tone="neutral">{shownRuntime?.name || shownRuntimeId}</Badge>
          <Badge tone={PERMISSION_TONE[permissionMode] || "neutral"}>
            {permissionMode}
          </Badge>
          {ticketId ? <Badge tone="teal">VK-{ticketId}</Badge> : null}
          {usage.inputTokens || usage.outputTokens ? (
            <Badge tone="sky">
              {usage.inputTokens + usage.outputTokens} tokens
            </Badge>
          ) : null}
        </div>
      </header>

      {unrouted ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
          <TriangleAlertIcon className="size-4 shrink-0 text-amber-600" />
          <span>
            {enabledProvider?.name} has no model yet, so a run here uses the
            agent's own configuration instead of this provider.
          </span>
          <a
            className="font-medium underline underline-offset-2"
            href="/settings?tab=providers"
          >
            Add a model
          </a>
        </div>
      ) : null}

      <Card className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden p-0">
        <AgentTranscript
          items={transcript}
          empty={
            <div className="grid h-full place-items-center px-6 text-center">
              <div className="grid gap-2">
                <BotIcon className="mx-auto size-8 opacity-40" />
                <p className="m-0 text-sm text-muted-foreground">
                  Ask for something and the agent starts working in {workspace}.
                </p>
                <p className="m-0 text-xs text-muted-foreground">
                  It answers here, asks before anything that needs your
                  approval, and every step is kept on the run.
                </p>
              </div>
            </div>
          }
        />
        <SessionControlBanner control={control} isOwner={isOwner} />
        {coworkLinks.length ? (
          <form
            className="flex items-center gap-2 border-t bg-sky-500/5 px-3 py-2"
            onSubmit={async (event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const said = String(
                new FormData(form).get("cowork") || "",
              ).trim();
              if (!said) return;
              try {
                // Said to every workspace on this ticket: it is one conversation about one piece of work.
                await Promise.all(
                  coworkLinks.map((link) => api.coworkSay(link.id, said)),
                );
                form.reset();
                await loadCowork();
              } catch (err) {
                onError(
                  err instanceof Error ? err.message : "Could not reach them",
                );
              }
            }}
          >
            <UsersIcon className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
            <Input
              name="cowork"
              className="h-8 border-0 bg-transparent text-xs shadow-none focus-visible:ring-0"
              placeholder={`Tell ${coworkLinks.map((link) => link.peerName).join(" and ")} something — they see this, and nothing else of this workspace`}
            />
            <Button type="submit" size="sm" variant="ghost">
              Send
            </Button>
          </form>
        ) : null}
        <AgentComposer
          settings={sessionSettings}
          suggestions={suggestions}
          resolveWorkspace={resolveWorkspace}
          draftKey={conversationId || (ticketId ? `ticket-${ticketId}` : "new")}
          request={pending[0]}
          queued={pending.length}
          running={Boolean(active)}
          busy={busy}
          canStart={Boolean(runtime?.available) && control.canSteer}
          placeholder={
            pending[0]
              ? pending[0].kind === "text"
                ? "Answer the agent"
                : "Answer above, or send a note"
              : active
                ? "Send a follow-up"
                : "Ask the agent to do something"
          }
          onAnswer={(response, display) => void answer(response, display)}
          onSend={(text) => void send(text)}
        />
      </Card>
    </div>
  );
}
