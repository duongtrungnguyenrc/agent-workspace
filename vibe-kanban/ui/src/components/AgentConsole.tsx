import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { acquireSocket } from "../lib/socket";
import {
  BotIcon,
  CircleStopIcon,
  RotateCcwIcon,
  SettingsIcon,
  TicketIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { api } from "../lib/api";
import type { TicketListItem } from "../types/kanban";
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
import { AgentTranscript } from "./AgentTranscript";
import { ConversationPicker } from "./ConversationPicker";
import { useWaitingAgents } from "../hooks/useWaitingAgents";
import {
  choiceStillOffered,
  hiddenModelNotice,
  modelChoicesFor,
} from "../lib/runtime-models";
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
  consoleWorking,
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
  note,
}: {
  onError: (message: string) => void;
  action?: React.ReactNode;
  /** A note handed over from elsewhere in the app, such as a comment written on a ticket. */
  note?: { text: string; at: number } | null;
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
  // A live session is not the same as a busy one: a Claude run stays open for the next message after it has answered.
  const working = useMemo(() => consoleWorking(history), [history]);
  const resumable = useMemo(() => resumableConsoleRun(history), [history]);
  const transcript = useMemo(() => consoleTranscript(history), [history]);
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
            }
          : { source: "agent-console" },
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

  // Only what the selected agent can actually be pointed at: the rest would be silently ignored at launch.
  const { choices: modelChoices, hidden: hiddenModels } = useMemo(
    () => modelChoicesFor(runtimeId, registry, policies),
    [runtimeId, registry, policies],
  );
  useEffect(() => {
    if (!choiceStillOffered(route, modelChoices)) setRoute("");
  }, [route, modelChoices]);

  // A provider this agent cannot reach is as much of a dead end as no provider: the run uses its own configuration.
  const enabledProvider = registry?.providers.find((item) => item.enabled);
  const targetCount = modelChoices.length;
  const unrouted = Boolean(enabledProvider) && targetCount === 0;

  const setting = (label: string, control: React.ReactNode, note?: string) => (
    <div className="grid gap-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {control}
      {note ? (
        <span className="text-[11px] leading-4 text-muted-foreground">
          {note}
        </span>
      ) : null}
    </div>
  );

  /**
   * Ten controls in one column is a list to scroll rather than a panel to read. They divide cleanly into what this
   * conversation is, which agent runs it, and what that agent is allowed to touch.
   */
  const group = (title: string, children: React.ReactNode) => (
    <section className="grid gap-2.5 border-t pt-3">
      <h4 className="m-0 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h4>
      {children}
    </section>
  );

  const sessionSettings = (
    <div className="grid gap-3.5">
      <p className="m-0 text-[11px] text-muted-foreground">
        These apply to the next run. A running agent keeps the workspace it
        started with.
      </p>
      {group(
        "Session",
        <>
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
        </>,
      )}
      {group(
        "Agent",
        <>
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
              onValueChange={(value) =>
                setRoute(value === "default" ? "" : value)
              }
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
                {modelChoices.map((choice) => (
                  <SelectItem key={choice.id} value={choice.id}>
                    <span className="flex min-w-0 items-baseline gap-1.5">
                      <span className="truncate">{choice.label}</span>
                      {choice.hint ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {choice.hint}
                        </span>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>,
            hiddenModelNotice(runtimeId, hiddenModels),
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
                  Allowed
                  {networkMode === "restricted" ? " (needs network)" : ""}
                </SelectItem>
              </SelectContent>
            </Select>,
          )}
        </>,
      )}
      {group(
        "Workspace",
        <>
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
              onValueChange={(value) =>
                setPermissionMode(value as PermissionMode)
              }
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
        </>,
      )}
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
            {active && working ? (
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
            // A session that has answered and is holding the conversation open reads as ready, not as still running.
            <Badge tone={waiting ? "amber" : working ? "violet" : "neutral"}>
              {waiting ? "Waiting for you" : working ? active.status : "Ready"}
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
            {hiddenModels
              ? `No model here can be used by ${shownRuntime?.name || shownRuntimeId}, so a run uses the agent's own configuration instead.`
              : `${enabledProvider?.name} has no model yet, so a run here uses the agent's own configuration instead of this provider.`}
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
        <AgentComposer
          settings={sessionSettings}
          suggestions={suggestions}
          resolveWorkspace={resolveWorkspace}
          draftKey={conversationId || (ticketId ? `ticket-${ticketId}` : "new")}
          insert={note}
          request={pending[0]}
          queued={pending.length}
          running={Boolean(active)}
          busy={busy}
          canStart={Boolean(runtime?.available)}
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
