import { useCallback, useEffect, useState } from "react";
import { acquireSocket } from "../lib/socket";
import {
  BotIcon,
  CircleStopIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { agentDrawerHref, openAgentDrawer } from "../lib/agent-drawer";
import { api } from "../lib/api";
import type {
  GatewayExecutionLease,
  GatewayInputRequest,
  GatewayRegistry,
  GatewayRoutingPolicy,
  GatewayRuntime,
} from "../types/gateway";
import { AgentComposer } from "./AgentComposer";
import { consoleSuggestions } from "./agent-console-model";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function TicketAgentControls({
  ticketId,
  onError,
}: {
  ticketId: number;
  onError: (message: string) => void;
}) {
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
  const [reasoningEffort, setReasoningEffort] = useState("medium");
  const [webSearch, setWebSearch] = useState(false);
  const [specialists, setSpecialists] = useState("");
  const [busy, setBusy] = useState(false);
  // What the agent is blocked on, so it can be answered here instead of only in the console.
  const [waiting, setWaiting] = useState<
    Array<{
      execution: GatewayExecutionLease;
      sessionId: string;
      requests: GatewayInputRequest[];
    }>
  >([]);

  const load = useCallback(async () => {
    try {
      const [items, runtimeItems, gatewayRegistry, policyItems] =
        await Promise.all([
          api.ticketExecutions(ticketId),
          api.gatewayRuntimes(),
          api.gatewayRegistry(),
          api.gatewayPolicies(),
        ]);
      setExecutions(items);
      setRuntimes(runtimeItems);
      setRegistry(gatewayRegistry);
      setPolicies(policyItems);
      // Falling back to the runtime default would ignore the configured providers, so prefer one when it exists.
      setTarget((current) =>
        current !== "default"
          ? current
          : policyItems.find((item) => item.enabled)?.id ||
            gatewayRegistry.routes.find((item) => item.enabled)?.id ||
            gatewayRegistry.models.find((item) => item.enabled)?.id ||
            "default",
      );
      const live = items.filter(
        (item) => item.sessionId && ["leased", "running"].includes(item.state),
      );
      const requests = await Promise.all(
        live.map(async (execution) => ({
          execution,
          sessionId: execution.sessionId as string,
          requests: await api
            .pendingAgentInputs(execution.sessionId as string)
            .catch(() => []),
        })),
      );
      setWaiting(requests.filter((entry) => entry.requests.length > 0));
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Failed to load ticket executions",
      );
    }
  }, [onError, ticketId]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const { socket, release } = acquireSocket();
    const refresh = () => void load();
    socket.on("gateway:event", refresh);
    socket.on("tickets:changed", refresh);
    return () => {
      socket.off("gateway:event", refresh);
      socket.off("tickets:changed", refresh);
      release();
    };
  }, [load]);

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
        workspace: {
          root: workspace,
          permissionMode,
          networkMode,
          approvalMode,
          reasoningEffort,
          webSearch: webSearch && networkMode !== "restricted",
        },
        specialists: specialists
          .split(",")
          .map((key) => key.trim())
          .filter(Boolean)
          .slice(0, 3)
          .map((key) => ({ key, runtimeId })),
        idempotencyKey: crypto.randomUUID(),
      });
      await load();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Dispatch failed");
    } finally {
      setBusy(false);
    }
  };

  const answer = async (
    sessionId: string,
    request: GatewayInputRequest,
    response: string | Record<string, unknown>,
  ) => {
    setBusy(true);
    try {
      await api.answerAgentInput(sessionId, request.requestId, response);
      await load();
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "The reply may have been delivered; refresh before retrying",
      );
      await load();
    } finally {
      setBusy(false);
    }
  };

  const control = async (
    execution: GatewayExecutionLease,
    action: "cancel" | "retry" | "resume",
  ) => {
    setBusy(true);
    try {
      await api.controlExecution(
        execution.id,
        action,
        action === "retry" ? { idempotencyKey: crypto.randomUUID() } : {},
      );
      await load();
    } catch (error) {
      onError(error instanceof Error ? error.message : `${action} failed`);
    } finally {
      setBusy(false);
    }
  };

  // Without a model or route the dispatch silently ignores the configured providers, so say so before it is started.
  const enabledProvider = registry?.providers.find((item) => item.enabled);
  const targetCount =
    policies.filter((item) => item.enabled).length +
    (registry?.routes.filter((item) => item.enabled).length || 0) +
    (registry?.models.filter((item) => item.enabled).length || 0);
  const unrouted = Boolean(enabledProvider) && targetCount === 0;
  // Dispatch needs somewhere to send the work. With no reachable provider these controls are noise, but they stay
  // while an execution exists, because that is where its approvals and its cancel button live.
  const reachable = Boolean(
    registry?.providers.some(
      (item) => item.enabled && item.health.status !== "unavailable",
    ),
  );

  if (!reachable && !executions.length && !waiting.length) return null;

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="flex flex-row items-center justify-between gap-3 px-4">
        <CardTitle className="flex items-center gap-2 text-sm">
          <BotIcon className="size-4" />
          Agent dispatch
        </CardTitle>
        <Button variant="outline" size="sm" onClick={load}>
          <RefreshCwIcon />
          Refresh
        </Button>
      </CardHeader>
      <CardContent className="grid gap-4 px-4">
        {unrouted ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
            <TriangleAlertIcon className="size-4 shrink-0 text-amber-600" />
            <span>
              {enabledProvider?.name} has no model yet, so a dispatch runs with
              the agent's own configuration instead of this provider.
            </span>
            <a
              className="font-medium underline underline-offset-2"
              href="/settings?tab=providers"
            >
              Add a model
            </a>
          </div>
        ) : null}
        {waiting.map((entry) => (
          <div
            key={entry.sessionId}
            className="overflow-hidden rounded-xl border border-amber-500/40"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-500/10 px-3 py-2">
              <span className="flex items-center gap-2 text-sm font-medium">
                <BotIcon className="size-4 text-amber-600" />
                The {entry.execution.role} agent is waiting for you
              </span>
              <Button variant="outline" size="sm" asChild>
                <a
                  href={agentDrawerHref(
                    ticketId,
                    entry.execution.conversationId,
                  )}
                  onClick={(event) =>
                    openAgentDrawer(
                      event,
                      agentDrawerHref(ticketId, entry.execution.conversationId),
                    )
                  }
                >
                  Open console
                </a>
              </Button>
            </div>
            <AgentComposer
              request={entry.requests[0]}
              queued={entry.requests.length}
              running
              busy={busy}
              canStart={false}
              placeholder="Answer the agent"
              suggestions={consoleSuggestions([], entry.requests[0])}
              onAnswer={(response) =>
                void answer(entry.sessionId, entry.requests[0], response)
              }
              onSend={(text) =>
                void answer(entry.sessionId, entry.requests[0], text)
              }
            />
          </div>
        ))}
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
          <Select value={runtimeId} onValueChange={setRuntimeId}>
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
                  {item.available ? "" : " (missing)"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={target} onValueChange={setTarget}>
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
          </Select>
          <Input
            value={workspace}
            onChange={(event) => setWorkspace(event.target.value)}
            aria-label="Workspace root"
            placeholder="Workspace root"
          />
          <Input
            value={specialists}
            onChange={(event) => setSpecialists(event.target.value)}
            aria-label="Specialists"
            placeholder="Specialists: review,test"
          />
          <Select value={permissionMode} onValueChange={setPermissionMode}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="read-only">Read only</SelectItem>
              <SelectItem value="workspace-write">Workspace write</SelectItem>
              <SelectItem value="full-workspace">Full workspace</SelectItem>
            </SelectContent>
          </Select>
          <Select value={networkMode} onValueChange={setNetworkMode}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="restricted">Network restricted</SelectItem>
              <SelectItem value="enabled">Network enabled</SelectItem>
            </SelectContent>
          </Select>
          <Select value={approvalMode} onValueChange={setApprovalMode}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="untrusted">Untrusted</SelectItem>
              <SelectItem value="on-failure">Approval on failure</SelectItem>
              <SelectItem value="on-request">Approval on request</SelectItem>
              <SelectItem value="never">Never ask</SelectItem>
            </SelectContent>
          </Select>
          <Select value={reasoningEffort} onValueChange={setReasoningEffort}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="low">Reasoning low</SelectItem>
              <SelectItem value="medium">Reasoning medium</SelectItem>
              <SelectItem value="high">Reasoning high</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={webSearch ? "on" : "off"}
            onValueChange={(value) => setWebSearch(value === "on")}
            disabled={networkMode === "restricted"}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off">Web search off</SelectItem>
              <SelectItem value="on">Web search allowed</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={dispatch} disabled={busy}>
            <PlayIcon />
            Dispatch approved task
          </Button>
          <Badge tone={permissionMode === "full-workspace" ? "rose" : "amber"}>
            {permissionMode}
          </Badge>
          <Badge tone="sky">Network {networkMode}</Badge>
          <Badge tone="amber">Approval {approvalMode}</Badge>
          {specialists.trim() ? (
            <Badge tone="neutral">Specialists use read-only workspace</Badge>
          ) : null}
        </div>
        {executions.length ? (
          <div className="grid gap-2">
            {executions.map((execution) => (
              <div
                key={execution.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <Badge
                      tone={
                        execution.state === "completed"
                          ? "emerald"
                          : execution.state === "failed"
                            ? "rose"
                            : "violet"
                      }
                    >
                      {execution.state}
                    </Badge>
                    <span className="font-medium">
                      {execution.role}
                      {execution.specialistKey
                        ? ` · ${execution.specialistKey}`
                        : ""}
                    </span>
                  </div>
                  <code className="mt-1 block text-[10px] text-muted-foreground">
                    {execution.runId}
                  </code>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" asChild>
                    <a
                      href={agentDrawerHref(ticketId, execution.conversationId)}
                      onClick={(event) =>
                        openAgentDrawer(
                          event,
                          agentDrawerHref(ticketId, execution.conversationId),
                        )
                      }
                    >
                      Open console
                    </a>
                  </Button>
                  {["pending", "leased", "running"].includes(
                    execution.state,
                  ) ? (
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => control(execution, "cancel")}
                      disabled={busy}
                    >
                      <CircleStopIcon />
                      Cancel
                    </Button>
                  ) : null}
                  {["failed", "cancelled", "completed"].includes(
                    execution.state,
                  ) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => control(execution, "retry")}
                      disabled={busy}
                    >
                      <RotateCcwIcon />
                      Retry
                    </Button>
                  ) : null}
                  {execution.state === "expired" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => control(execution, "resume")}
                      disabled={busy}
                    >
                      <RotateCcwIcon />
                      Resume
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            No executions yet. Dispatch is allowed only while the current
            execution plan remains approved.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
