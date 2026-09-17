import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io } from "socket.io-client";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  BotIcon,
  CircleStopIcon,
  CornerDownLeftIcon,
  CpuIcon,
  FilePenLineIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  TerminalSquareIcon,
  WrenchIcon,
} from "lucide-react";
import { api } from "../lib/api";
import type { TicketListItem } from "../types/kanban";
import type {
  GatewayConversation,
  GatewayHistory,
  GatewayRegistry,
  GatewayRoutingPolicy,
  GatewayRunEvent,
  GatewayRuntime,
  GatewayWorkspace,
} from "../types/gateway";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { activeConsoleRun, buildTicketAgentPrompt, consoleRunAction, consoleTimeline, resolveConsoleTarget, resumableConsoleRun } from "./agent-console-model";

type PendingInput = { requestId: string; prompt: string; sensitive: number; status: string };
type PermissionMode = GatewayWorkspace["permissionMode"];
type NetworkMode = GatewayWorkspace["networkMode"];
type ApprovalMode = GatewayWorkspace["approvalMode"];
type TimelineItem = ReturnType<typeof consoleTimeline>[number];

function TimelineEntry({ item }: { item: TimelineItem }) {
  const payload: Record<string, unknown> = item.payload;
  const content = payload.content ?? payload.delta ?? payload.message ?? payload.error;
  const paths: unknown[] = Array.isArray(payload.paths) ? payload.paths : payload.path ? [payload.path] : [];
  const isError = item.label === "run.error" || item.label.endsWith(".failed");
  const isUsage = item.label === "usage.updated";
  const isTool = item.label.includes("tool") || item.label.includes("command");
  const isWorkspace = item.label === "workspace.changed" || paths.length > 0;

  return (
    <div className={`grid grid-cols-[76px_minmax(0,1fr)] gap-3 border-b pb-3 last:border-0 ${isError ? "rounded-lg bg-destructive/5 p-3" : ""}`}>
      <span className="font-mono text-[10px] text-muted-foreground">
        {new Date(item.at).toLocaleTimeString()}<br />{item.label}
      </span>
      <div className="min-w-0 text-sm leading-6">
        {isError ? <AlertTriangleIcon className="mb-2 size-4 text-destructive" /> : null}
        {isTool ? <WrenchIcon className="mb-2 size-4 text-sky-600" /> : null}
        {isWorkspace ? <FilePenLineIcon className="mb-2 size-4 text-amber-600" /> : null}
        {isUsage ? (
          <div className="flex flex-wrap gap-2">
            {Object.entries(payload).map(([key, value]) => <Badge key={key} tone="sky">{key}: {String(value)}</Badge>)}
          </div>
        ) : paths.length ? (
          <div className="grid gap-1">{paths.map((path) => <code key={String(path)} className="break-all text-xs">{String(path)}</code>)}</div>
        ) : content !== undefined ? (
          <p className="whitespace-pre-wrap break-words">{String(content)}</p>
        ) : (
          <pre className="m-0 whitespace-pre-wrap break-words font-mono text-xs">{JSON.stringify(payload, null, 2)}</pre>
        )}
      </div>
    </div>
  );
}

export function AgentConsolePage({ onBack, onError }: { onBack: () => void; onError: (message: string) => void }) {
  const initialTicketId = Number(new URLSearchParams(window.location.search).get("ticket")) || 0;
  const initialConversationId = new URLSearchParams(window.location.search).get("conversation") || "";
  const [tickets, setTickets] = useState<TicketListItem[]>([]);
  const [ticketId, setTicketId] = useState(initialTicketId);
  const [includeTicketContext, setIncludeTicketContext] = useState(Boolean(initialTicketId));
  const [conversations, setConversations] = useState<GatewayConversation[]>([]);
  const [conversationId, setConversationId] = useState(initialConversationId);
  const [history, setHistory] = useState<GatewayHistory | null>(null);
  const [runtimes, setRuntimes] = useState<GatewayRuntime[]>([]);
  const [registry, setRegistry] = useState<GatewayRegistry | null>(null);
  const [policies, setPolicies] = useState<GatewayRoutingPolicy[]>([]);
  const [runtimeId, setRuntimeId] = useState("codex");
  const [route, setRoute] = useState("");
  const [workspace, setWorkspace] = useState(".");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("full-workspace");
  const [networkMode, setNetworkMode] = useState<NetworkMode>("enabled");
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>("on-request");
  const [prompt, setPrompt] = useState("");
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<PendingInput[]>([]);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const liveRun = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [conversationItems, runtimeItems, gatewayRegistry, policyItems, ticketCollection] = await Promise.all([
        api.conversations(), api.gatewayRuntimes(), api.gatewayRegistry(), api.gatewayPolicies(), api.tickets(),
      ]);
      setConversations(conversationItems.filter((item) => !ticketId || item.ticketId === ticketId));
      setRuntimes(runtimeItems);
      setRegistry(gatewayRegistry);
      setPolicies(policyItems);
      setTickets(ticketCollection.tickets.filter((item) => item.type === "task"));
      setRoute((current) => current || policyItems.find((item) => item.enabled)?.id || gatewayRegistry.routes.find((item) => item.enabled)?.id || gatewayRegistry.models.find((item) => item.enabled)?.id || "");
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to load agent console");
    }
  }, [onError, ticketId]);

  const refreshHistory = useCallback(async (id = conversationId) => {
    if (!id) return;
    try {
      const value = await api.conversationHistory(id);
      setHistory(value);
      const active = activeConsoleRun(value);
      const latestSessionRun = active || resumableConsoleRun(value);
      liveRun.current = active?.id || null;
      if (latestSessionRun?.session) {
        const [requests, selectedWorkspace] = await Promise.all([
          active ? api.pendingAgentInputs(active.session!.id) : Promise.resolve([]), api.gatewayWorkspace(latestSessionRun.session.workspaceId),
        ]);
        setPending(requests);
        setWorkspace(selectedWorkspace.root);
        setPermissionMode(selectedWorkspace.permissionMode);
        setNetworkMode(selectedWorkspace.networkMode);
        setApprovalMode(selectedWorkspace.approvalMode);
      } else {
        setPending([]);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to load conversation");
    }
  }, [conversationId, onError]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (conversationId) void refreshHistory(conversationId); }, [conversationId, refreshHistory]);
  useEffect(() => {
    const socket = io("/", { transports: ["websocket", "polling"] });
    const handler = (event: GatewayRunEvent) => { if (event.runId === liveRun.current) void refreshHistory(); };
    const catchUp = () => {
      setConnected(true);
      if (liveRun.current) socket.emit("gateway:catch-up", { runId: liveRun.current, after: 0 }, () => void refreshHistory());
    };
    socket.on("connect", catchUp);
    socket.on("disconnect", () => setConnected(false));
    socket.on("gateway:event", handler);
    return () => { socket.close(); };
  }, [refreshHistory]);

  const active = useMemo(() => activeConsoleRun(history), [history]);
  const resumable = useMemo(() => resumableConsoleRun(history), [history]);
  const timeline = useMemo(() => consoleTimeline(history), [history]);

  const launch = async () => {
    if (!prompt.trim() || !runtimeId) return;
    setBusy(true);
    try {
      const selectedPolicy = policies.find((item) => item.id === route);
      const selectedAlias = registry?.routes.find((item) => item.id === route);
      const selection = selectedPolicy
        ? { id: route, kind: "policy" as const }
        : selectedAlias
          ? { id: route, kind: "route" as const, modelId: selectedAlias.modelId }
          : route
            ? { id: route, kind: "model" as const }
            : { id: "", kind: "default" as const };
      const target = await resolveConsoleTarget(runtimeId, selection, (policyId) => api.previewGatewayRoute({ policyId }));
      const ticket = includeTicketContext && ticketId ? await api.ticket(ticketId) : null;
      const launchPrompt = buildTicketAgentPrompt(ticket, prompt, includeTicketContext);
      let id = conversationId;
      if (!id) {
        const created = await api.createConversation({ title: prompt.trim().slice(0, 72), ticketId: ticketId || undefined });
        id = created.id;
        setConversationId(id);
      }
      const selected = await api.selectGatewayWorkspace({ root: workspace, permissionMode, networkMode, approvalMode });
      const run = await api.startGatewayRun({
        conversationId: id,
        kind: "agent",
        ticketId: ticketId || undefined,
        runtimeId: target.runtimeId,
        modelId: target.modelId,
        routeId: target.routeId,
        idempotencyKey: crypto.randomUUID(),
        contextSnapshot: ticket ? { ticketId, title: ticket.title, specification: ticket.specification, executionPlan: ticket.execution_plan, source: "agent-console" } : { source: "agent-console" },
      });
      if (target.decision) await api.appendGatewayRunEvent(run.id, "route.selected", { ...target.decision, policyId: target.policyId });
      await api.appendMessage(id, { runId: run.id, role: "user", content: prompt });
      const session = await api.startAgentSession({ runId: run.id, runtimeId: target.runtimeId, workspaceId: selected.id });
      liveRun.current = run.id;
      await api.launchGatewayRuntime(session.id, { prompt: launchPrompt, model: target.modelId });
      setPrompt("");
      await load();
      await refreshHistory(id);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Launch failed");
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!active?.session || !input.trim() || !history) return;
    const value = input;
    setBusy(true);
    try {
      if (pending[0]) await api.answerAgentInput(active.session.id, pending[0].requestId, value);
      else await api.sendGatewayRuntimeInput(active.session.id, value);
      await api.appendMessage(history.conversation.id, { runId: active.id, role: "user", content: value });
      setInput("");
      await refreshHistory();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Input may have been delivered; refresh before retrying");
      await refreshHistory();
    } finally {
      setBusy(false);
    }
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
        await api.launchGatewayRuntime(resumable.session.id, { prompt: "Continue from the interrupted run.", model: resumable.modelId || undefined, resumeId: resumable.session.resumeId || undefined });
        await refreshHistory();
        return;
      }
      const run = await api.retryGatewayRun(resumable.id, { idempotencyKey: crypto.randomUUID() });
      const session = await api.startAgentSession({ runId: run.id, runtimeId: resumable.runtimeId || runtimeId, workspaceId: resumable.session.workspaceId, resumeId: resumable.session.resumeId || undefined });
      liveRun.current = run.id;
      await api.launchGatewayRuntime(session.id, { prompt: "Continue from the previous run.", model: resumable.modelId || undefined, resumeId: resumable.session.resumeId || undefined });
      await refreshHistory();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Retry failed");
    } finally {
      setBusy(false);
    }
  };

  const locked = Boolean(active);
  const permissionTone = permissionMode === "full-workspace" ? "rose" : permissionMode === "workspace-write" ? "amber" : "sky";

  return (
    <section className="grid gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}><ArrowLeftIcon />Board</Button><h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">Agent Console</h1><p className="text-sm text-muted-foreground">Run Codex or Claude Code, answer prompts inline, and inspect durable output.</p></div>
        <div className="flex items-center gap-2"><Badge tone={connected ? "emerald" : "amber"}>{connected ? "Live" : "Reconnecting"}</Badge><Button variant="outline" onClick={() => refreshHistory()} disabled={!conversationId}><RefreshCwIcon />Refresh</Button>{active ? <Button variant="destructive" onClick={stop} disabled={busy}><CircleStopIcon />Stop</Button> : null}</div>
      </header>
      <div className="grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)_300px]">
        <aside className="grid content-start gap-4"><Card className="gap-3 py-4"><CardHeader className="px-4"><CardTitle className="text-sm">Session setup</CardTitle></CardHeader><CardContent className="grid gap-3 px-4">
          <label className="grid gap-1 text-xs text-muted-foreground">Conversation<Select value={conversationId || "new"} onValueChange={(value) => { setConversationId(value === "new" ? "" : value); setHistory(null); }}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="new">New conversation</SelectItem>{conversations.map((item) => <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}</SelectContent></Select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Ticket<Select value={ticketId ? String(ticketId) : "none"} onValueChange={(value) => { setTicketId(value === "none" ? 0 : Number(value)); setConversationId(""); setHistory(null); }} disabled={locked}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="none">Standalone session</SelectItem>{tickets.map((item) => <SelectItem key={item.id} value={String(item.id)}>VK-{item.id} · {item.title}</SelectItem>)}</SelectContent></Select></label>
          {ticketId ? <label className="flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" checked={includeTicketContext} onChange={(event) => setIncludeTicketContext(event.target.checked)} disabled={locked} />Attach ticket context</label> : null}
          <label className="grid gap-1 text-xs text-muted-foreground">Runtime<Select value={runtimeId} onValueChange={setRuntimeId} disabled={locked}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>{runtimes.map((item) => <SelectItem key={item.id} value={item.id} disabled={!item.available}>{item.name}{item.available ? "" : " (unavailable)"}</SelectItem>)}</SelectContent></Select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Model or policy<Select value={route || "default"} onValueChange={(value) => setRoute(value === "default" ? "" : value)} disabled={locked}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="default">Runtime default</SelectItem>{policies.filter((item) => item.enabled).map((item) => <SelectItem key={item.id} value={item.id}>Policy · {item.name}</SelectItem>)}{registry?.routes.filter((item) => item.enabled).map((item) => <SelectItem key={item.id} value={item.id}>Route · {item.name}</SelectItem>)}{registry?.models.filter((item) => item.enabled).map((item) => <SelectItem key={item.id} value={item.id}>Model · {item.displayName}</SelectItem>)}</SelectContent></Select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Workspace<Input value={workspace} onChange={(event) => setWorkspace(event.target.value)} disabled={locked} /></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Workspace access<Select value={permissionMode} onValueChange={(value) => setPermissionMode(value as PermissionMode)} disabled={locked}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="read-only">Read only</SelectItem><SelectItem value="workspace-write">Workspace write</SelectItem><SelectItem value="full-workspace">Full workspace</SelectItem></SelectContent></Select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Network<Select value={networkMode} onValueChange={(value) => setNetworkMode(value as NetworkMode)} disabled={locked}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="restricted">Restricted</SelectItem><SelectItem value="enabled">Enabled</SelectItem></SelectContent></Select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Approvals<Select value={approvalMode} onValueChange={(value) => setApprovalMode(value as ApprovalMode)} disabled={locked}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="untrusted">Untrusted</SelectItem><SelectItem value="on-failure">On failure</SelectItem><SelectItem value="on-request">On request</SelectItem><SelectItem value="never">Never ask</SelectItem></SelectContent></Select></label>
          <label className="grid gap-1 text-xs text-muted-foreground">Prompt<Textarea rows={6} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="What should the agent do?" /></label><Button onClick={launch} disabled={busy || !prompt.trim() || locked}><PlayIcon />Launch agent</Button>
        </CardContent></Card></aside>
        <Card className="min-h-[64vh] gap-0 overflow-hidden py-0"><CardHeader className="border-b px-4 py-3"><CardTitle className="flex items-center gap-2 text-sm"><TerminalSquareIcon className="size-4" />{history?.conversation.title || "No conversation selected"}{active ? <Badge tone="violet">Agent · {active.status}</Badge> : null}</CardTitle></CardHeader><CardContent className="flex min-h-0 flex-1 flex-col px-0"><div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">{timeline.length ? timeline.map((item) => <TimelineEntry key={item.id} item={item} />) : <div className="grid min-h-80 place-items-center text-center text-sm text-muted-foreground"><div><BotIcon className="mx-auto mb-3 size-8 opacity-50" /><p>Select a conversation or launch an agent.</p></div></div>}</div><div className={`border-t p-3 ${pending[0] ? "bg-amber-500/5" : ""}`}>{pending[0] ? <div className="mb-2"><p className="text-sm font-medium">Agent question</p><p className="text-sm text-muted-foreground">{pending[0].prompt}</p>{pending.length > 1 ? <p className="text-xs text-muted-foreground">{pending.length - 1} more question(s) queued</p> : null}</div> : null}<div className="flex items-end gap-2"><Textarea rows={2} value={input} onChange={(event) => setInput(event.target.value)} placeholder={pending[0] ? "Answer inline" : "Send follow-up input"} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void send(); }} disabled={!active} /><Button size="icon" aria-label="Send input" onClick={send} disabled={!active || !input.trim() || busy}><CornerDownLeftIcon /></Button></div>{pending[0] ? <p className="mt-2 text-xs text-amber-600">Waiting for input · {pending[0].sensitive ? "Sensitive reply is delivered only to the attached runtime" : "Reply is stored with the run"}</p> : null}</div></CardContent></Card>
        <aside className="grid content-start gap-4"><Card className="gap-3 py-4"><CardHeader className="px-4"><CardTitle className="flex items-center gap-2 text-sm"><CpuIcon className="size-4" />Run inspector</CardTitle></CardHeader><CardContent className="grid gap-2 px-4 text-sm"><div className="flex flex-wrap gap-1"><Badge tone={permissionTone}>{permissionMode}</Badge><Badge tone={networkMode === "enabled" ? "sky" : "neutral"}>Network {networkMode}</Badge><Badge tone={approvalMode === "never" ? "rose" : "amber"}>Approval {approvalMode}</Badge></div>{permissionMode === "full-workspace" ? <p className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-xs text-rose-700">This agent can read and modify the full selected workspace.</p> : null}{active ? <><p><span className="text-muted-foreground">Runtime</span><br />{active.runtimeId}</p><p><span className="text-muted-foreground">Status</span><br />{active.status}</p><p><span className="text-muted-foreground">Resume id</span><br /><code className="break-all text-xs">{active.session?.resumeId || "Pending"}</code></p></> : <p className="text-muted-foreground">No active run.</p>}{resumable && !active && consoleRunAction(resumable.status) ? <Button variant="outline" onClick={retry} disabled={busy}><RotateCcwIcon />{consoleRunAction(resumable.status) === "resume" ? "Resume" : "Retry"}</Button> : null}</CardContent></Card><Card className="gap-3 py-4"><CardHeader className="px-4"><CardTitle className="text-sm">Available runtimes</CardTitle></CardHeader><CardContent className="grid gap-2 px-4">{runtimes.map((item) => <div key={item.id} className="flex items-center justify-between gap-2 text-sm"><span>{item.name}</span><Badge tone={item.available ? "emerald" : "rose"}>{item.available ? `Ready · ${item.version}` : "Missing"}</Badge></div>)}</CardContent></Card></aside>
      </div>
    </section>
  );
}
