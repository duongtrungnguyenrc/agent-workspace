import { useCallback, useEffect, useState } from "react";
import { io } from "socket.io-client";
import { BotIcon, CircleStopIcon, PlayIcon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { api } from "../lib/api";
import type { GatewayExecutionLease, GatewayRegistry, GatewayRoutingPolicy, GatewayRuntime } from "../types/gateway";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function TicketAgentControls({ ticketId, onError }: { ticketId: number; onError: (message: string) => void }) {
  const [executions, setExecutions] = useState<GatewayExecutionLease[]>([]);
  const [runtimes, setRuntimes] = useState<GatewayRuntime[]>([]);
  const [registry, setRegistry] = useState<GatewayRegistry | null>(null);
  const [policies, setPolicies] = useState<GatewayRoutingPolicy[]>([]);
  const [runtimeId, setRuntimeId] = useState("codex");
  const [target, setTarget] = useState("default");
  const [workspace, setWorkspace] = useState(".");
  const [permissionMode, setPermissionMode] = useState("full-workspace");
  const [networkMode, setNetworkMode] = useState("enabled");
  const [approvalMode, setApprovalMode] = useState("on-request");
  const [specialists, setSpecialists] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [items, runtimeItems, gatewayRegistry, policyItems] = await Promise.all([api.ticketExecutions(ticketId), api.gatewayRuntimes(), api.gatewayRegistry(), api.gatewayPolicies()]);
      setExecutions(items); setRuntimes(runtimeItems); setRegistry(gatewayRegistry); setPolicies(policyItems);
    } catch (error) { onError(error instanceof Error ? error.message : "Failed to load ticket executions"); }
  }, [onError, ticketId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const socket = io("/", { transports: ["websocket", "polling"] }); const refresh = () => void load(); socket.on("gateway:event", refresh); socket.on("tickets:changed", refresh); return () => { socket.close(); }; }, [load]);

  const dispatch = async () => {
    setBusy(true);
    try {
      const policy = policies.find((item) => item.id === target);
      const route = registry?.routes.find((item) => item.id === target);
      await api.dispatchTicket(ticketId, {
        runtimeId,
        policyId: policy?.id,
        routeId: route?.id,
        modelId: !policy && !route && target !== "default" ? target : undefined,
        workspace: { root: workspace, permissionMode, networkMode, approvalMode },
        specialists: specialists.split(",").map((key) => key.trim()).filter(Boolean).slice(0, 3).map((key) => ({ key, runtimeId })),
        idempotencyKey: crypto.randomUUID(),
      });
      await load();
    } catch (error) { onError(error instanceof Error ? error.message : "Dispatch failed"); } finally { setBusy(false); }
  };

  const control = async (execution: GatewayExecutionLease, action: "cancel" | "retry" | "resume") => {
    setBusy(true);
    try { await api.controlExecution(execution.id, action, action === "retry" ? { idempotencyKey: crypto.randomUUID() } : {}); await load(); }
    catch (error) { onError(error instanceof Error ? error.message : `${action} failed`); } finally { setBusy(false); }
  };

  return <Card className="gap-3 py-4"><CardHeader className="flex flex-row items-center justify-between gap-3 px-4"><CardTitle className="flex items-center gap-2 text-sm"><BotIcon className="size-4" />Agent dispatch</CardTitle><Button variant="outline" size="sm" onClick={load}><RefreshCwIcon />Refresh</Button></CardHeader><CardContent className="grid gap-4 px-4"><div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4"><Select value={runtimeId} onValueChange={setRuntimeId}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>{runtimes.map((item) => <SelectItem key={item.id} value={item.id} disabled={!item.available}>{item.name}{item.available ? "" : " (missing)"}</SelectItem>)}</SelectContent></Select><Select value={target} onValueChange={setTarget}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="default">Runtime default</SelectItem>{policies.filter((item) => item.enabled).map((item) => <SelectItem key={item.id} value={item.id}>Policy · {item.name}</SelectItem>)}{registry?.routes.filter((item) => item.enabled).map((item) => <SelectItem key={item.id} value={item.id}>Route · {item.name}</SelectItem>)}{registry?.models.filter((item) => item.enabled).map((item) => <SelectItem key={item.id} value={item.id}>Model · {item.displayName}</SelectItem>)}</SelectContent></Select><Input value={workspace} onChange={(event) => setWorkspace(event.target.value)} aria-label="Workspace root" placeholder="Workspace root" /><Input value={specialists} onChange={(event) => setSpecialists(event.target.value)} aria-label="Specialists" placeholder="Specialists: review,test" /><Select value={permissionMode} onValueChange={setPermissionMode}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="read-only">Read only</SelectItem><SelectItem value="workspace-write">Workspace write</SelectItem><SelectItem value="full-workspace">Full workspace</SelectItem></SelectContent></Select><Select value={networkMode} onValueChange={setNetworkMode}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="restricted">Network restricted</SelectItem><SelectItem value="enabled">Network enabled</SelectItem></SelectContent></Select><Select value={approvalMode} onValueChange={setApprovalMode}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="untrusted">Untrusted</SelectItem><SelectItem value="on-failure">Approval on failure</SelectItem><SelectItem value="on-request">Approval on request</SelectItem><SelectItem value="never">Never ask</SelectItem></SelectContent></Select></div><div className="flex flex-wrap items-center gap-2"><Button onClick={dispatch} disabled={busy}><PlayIcon />Dispatch approved task</Button><Badge tone={permissionMode === "full-workspace" ? "rose" : "amber"}>{permissionMode}</Badge><Badge tone="sky">Network {networkMode}</Badge><Badge tone="amber">Approval {approvalMode}</Badge>{specialists.trim() ? <Badge tone="neutral">Specialists use read-only workspace</Badge> : null}</div>{executions.length ? <div className="grid gap-2">{executions.map((execution) => <div key={execution.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"><div><div className="flex items-center gap-2"><Badge tone={execution.state === "completed" ? "emerald" : execution.state === "failed" ? "rose" : "violet"}>{execution.state}</Badge><span className="font-medium">{execution.role}{execution.specialistKey ? ` · ${execution.specialistKey}` : ""}</span></div><code className="mt-1 block text-[10px] text-muted-foreground">{execution.runId}</code></div><div className="flex gap-2"><Button variant="outline" size="sm" asChild><a href={`/agent?ticket=${ticketId}${execution.conversationId ? `&conversation=${encodeURIComponent(execution.conversationId)}` : ""}`}>Open console</a></Button>{["pending", "leased", "running"].includes(execution.state) ? <Button variant="destructive" size="sm" onClick={() => control(execution, "cancel")} disabled={busy}><CircleStopIcon />Cancel</Button> : null}{["failed", "cancelled", "completed"].includes(execution.state) ? <Button variant="outline" size="sm" onClick={() => control(execution, "retry")} disabled={busy}><RotateCcwIcon />Retry</Button> : null}{execution.state === "expired" ? <Button variant="outline" size="sm" onClick={() => control(execution, "resume")} disabled={busy}><RotateCcwIcon />Resume</Button> : null}</div></div>)}</div> : <p className="text-sm text-muted-foreground">No executions yet. Dispatch is allowed only while the current execution plan remains approved.</p>}</CardContent></Card>;
}
