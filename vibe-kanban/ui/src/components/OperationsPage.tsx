import { useCallback, useEffect, useState } from "react";
import { acquireSocket } from "../lib/socket";
import {
  ActivityIcon,
  ArrowLeftIcon,
  CircleStopIcon,
  DollarSignIcon,
  GaugeIcon,
  HeartPulseIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const money = (value: unknown) => `$${Number(value || 0).toFixed(4)}`;
const integer = (value: unknown) => Number(value || 0).toLocaleString();

export function OperationsPage({
  onBack,
  onError,
  onOpenLimits,
}: {
  onBack: () => void;
  onError: (message: string) => void;
  onOpenLimits: () => void;
}) {
  const [data, setData] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.gatewayOperations());
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Failed to load operations",
      );
    }
  }, [onError]);

  useEffect(() => {
    void load();
    const { socket, release } = acquireSocket();
    let timer: number | undefined;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(), 200);
    };
    socket.on("gateway:event", refresh);
    socket.on("tickets:changed", refresh);
    return () => {
      window.clearTimeout(timer);
      socket.off("gateway:event", refresh);
      socket.off("tickets:changed", refresh);
      release();
    };
  }, [load]);

  if (!data)
    return (
      <div className="grid min-h-80 place-items-center text-sm text-muted-foreground">
        Loading gateway operations…
      </div>
    );

  const feed = [
    ...data.errors.map((item: any) => ({ ...item, kind: "error" })),
    ...data.routes.map((item: any) => ({ ...item, kind: "route" })),
  ]
    .sort((a: any, b: any) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 20);

  return (
    <section className="grid gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
            <ArrowLeftIcon />
            Board
          </Button>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
            Gateway Operations
          </h1>
          <p className="text-sm text-muted-foreground">
            Live usage, health, routing, and the agents running right now.
            Budgets and retention live in Settings.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onOpenLimits}>
            <SlidersHorizontalIcon />
            Limits &amp; retention
          </Button>
          <Button variant="outline" onClick={load}>
            <RefreshCwIcon />
            Refresh
          </Button>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="py-4">
          <CardContent className="px-4">
            <GaugeIcon className="mb-3 size-5 text-violet-600" />
            <p className="text-2xl font-semibold">
              {integer(data.totals.totalTokens)}
            </p>
            <p className="text-xs text-muted-foreground">Total tokens</p>
          </CardContent>
        </Card>
        <Card className="py-4">
          <CardContent className="px-4">
            <DollarSignIcon className="mb-3 size-5 text-emerald-600" />
            <p className="text-2xl font-semibold">
              {money(data.totals.estimatedCostUsd)}
            </p>
            <p className="text-xs text-muted-foreground">Estimated cost</p>
          </CardContent>
        </Card>
        <Card className="py-4">
          <CardContent className="px-4">
            <ActivityIcon className="mb-3 size-5 text-sky-600" />
            <p className="text-2xl font-semibold">
              {integer(data.active.length)}
            </p>
            <p className="text-xs text-muted-foreground">Active agents</p>
          </CardContent>
        </Card>
        <Card className="py-4">
          <CardContent className="px-4">
            <ShieldAlertIcon className="mb-3 size-5 text-amber-600" />
            <p className="text-2xl font-semibold">
              {integer(data.errors.length)}
            </p>
            <p className="text-xs text-muted-foreground">Recent errors</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(320px,0.8fr)]">
        <div className="grid content-start gap-4">
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm">Active agent sessions</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 px-4">
              {data.active.length ? (
                data.active.map((item: any) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
                  >
                    <div>
                      <Badge tone="violet">{item.status}</Badge>
                      <span className="ml-2 font-medium">
                        {item.runtimeId}
                        {item.ticketId ? ` · VK-${item.ticketId}` : ""}
                      </span>
                      <code className="mt-1 block text-[10px] text-muted-foreground">
                        {item.runId}
                      </code>
                    </div>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={async () => {
                        await api.cancelOperationsRun(item.runId);
                        await load();
                      }}
                    >
                      <CircleStopIcon />
                      Cancel
                    </Button>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No active sessions.
                </p>
              )}
            </CardContent>
          </Card>

          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm">Usage by model</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 px-4">
              {data.breakdowns.models.length ? (
                data.breakdowns.models.map((item: any) => (
                  <div
                    key={item.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 border-b py-2 text-sm last:border-0"
                  >
                    <code className="truncate text-xs">{item.id}</code>
                    <span>{integer(item.totalTokens)} tok</span>
                    <span>{money(item.estimatedCostUsd)}</span>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No model usage recorded yet.
                </p>
              )}
            </CardContent>
          </Card>

          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm">
                Recent routing and errors
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 px-4">
              {feed.length ? (
                feed.map((item: any) => (
                  <div
                    key={`${item.kind}-${item.runId}-${item.sequence}`}
                    className="rounded-lg border p-3 text-xs"
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <Badge tone={item.kind === "error" ? "rose" : "sky"}>
                        {item.kind}
                      </Badge>
                      <span className="text-muted-foreground">
                        {new Date(item.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <pre className="m-0 whitespace-pre-wrap break-words">
                      {JSON.stringify(item.payload, null, 2)}
                    </pre>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No routing activity yet.
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        <aside className="grid content-start gap-4">
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="flex items-center gap-2 text-sm">
                <HeartPulseIcon className="size-4 text-primary" />
                Provider health
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 px-4">
              {data.providers.length ? (
                data.providers.map((provider: any) => (
                  <div
                    key={provider.id}
                    className="flex items-center justify-between gap-2 text-sm"
                  >
                    <span className="truncate">{provider.name}</span>
                    <Badge
                      tone={
                        provider.health.status === "healthy"
                          ? "emerald"
                          : provider.health.status === "unavailable"
                            ? "rose"
                            : "amber"
                      }
                    >
                      {provider.health.status}
                    </Badge>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No providers configured yet.
                </p>
              )}
            </CardContent>
          </Card>

          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm">Active limits</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 px-4">
              {data.limits.length ? (
                data.limits.map((item: any) => (
                  <div key={item.id} className="rounded-lg border p-2 text-xs">
                    <Badge tone="neutral">
                      {item.scopeType}
                      {item.scopeId ? ` · ${item.scopeId}` : ""}
                    </Badge>
                    <p className="mt-1 text-muted-foreground">
                      {item.budgetUsd !== null
                        ? money(item.budgetUsd)
                        : "No budget"}{" "}
                      · {item.maxConcurrency ?? "∞"} concurrent ·{" "}
                      {item.timeoutMs ?? "default"} ms ·{" "}
                      {item.maxRetries ?? "default"} retries
                    </p>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No limits configured.
                </p>
              )}
              <Button
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={onOpenLimits}
              >
                <SlidersHorizontalIcon />
                Edit in Settings
              </Button>
            </CardContent>
          </Card>
        </aside>
      </div>
    </section>
  );
}
