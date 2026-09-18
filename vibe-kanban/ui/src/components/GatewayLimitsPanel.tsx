import { useCallback, useEffect, useState } from "react";
import {
  GaugeIcon,
  LoaderCircleIcon,
  SaveIcon,
  Trash2Icon,
  TimerResetIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api";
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

type Limit = {
  id: string;
  scopeType: string;
  scopeId: string | null;
  budgetUsd: number | null;
  maxConcurrency: number | null;
  timeoutMs: number | null;
  maxRetries: number | null;
  retentionDays: number | null;
};

const SCOPES = ["global", "provider", "model", "runtime", "policy"];
const money = (value: unknown) => `$${Number(value || 0).toFixed(4)}`;
const optional = (value: string) => (value === "" ? null : Number(value));

export function GatewayLimitsPanel({
  onError,
}: {
  onError: (message: string | null) => void;
}) {
  const [limits, setLimits] = useState<Limit[] | null>(null);
  const [form, setForm] = useState({
    scopeType: "global",
    scopeId: "",
    budget: "",
    concurrency: "",
    timeout: "",
    retries: "",
  });
  const [retention, setRetention] = useState("30");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const summary = await api.gatewayOperations();
      setLimits((summary.limits || []) as Limit[]);
      onError(null);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Failed to load gateway limits",
      );
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveLimit = async () => {
    setBusy(true);
    try {
      await api.saveGatewayLimit({
        scopeType: form.scopeType,
        scopeId: form.scopeType === "global" ? "" : form.scopeId,
        budgetUsd: optional(form.budget),
        maxConcurrency: optional(form.concurrency),
        timeoutMs: optional(form.timeout),
        maxRetries: optional(form.retries),
        retentionDays: Number(retention),
        enabled: true,
      });
      toast.success("Limit saved");
      await load();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Limit save failed");
    } finally {
      setBusy(false);
    }
  };

  const applyRetention = async () => {
    setBusy(true);
    try {
      const preview = await api.previewRetention(Number(retention));
      if (preview.count === 0) {
        toast.info("Nothing to remove", {
          description: `No terminal conversation is older than ${retention} days.`,
        });
        return;
      }
      if (
        !window.confirm(
          `Remove ${preview.count} expired conversation(s)? This cannot be undone.`,
        )
      )
        return;
      const result = await api.applyRetention(Number(retention));
      toast.success(`Removed ${result.deletedConversations} conversation(s)`);
      await load();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Retention failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.9fr)]">
      <Card className="p-5">
        <div className="mb-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <GaugeIcon className="size-4 text-primary" /> Budgets and throttles
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            A limit applies to everything in its scope. Leave a field blank to
            inherit the default.
          </p>
        </div>
        <div className="grid gap-4 rounded-xl border bg-muted/20 p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="limit-scope">Scope</Label>
              <Select
                value={form.scopeType}
                onValueChange={(value) =>
                  setForm((current) => ({ ...current, scopeType: value }))
                }
              >
                <SelectTrigger id="limit-scope" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SCOPES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {form.scopeType === "global" ? null : (
              <div className="grid gap-1.5">
                <Label htmlFor="limit-scope-id">{form.scopeType} id</Label>
                <Input
                  id="limit-scope-id"
                  value={form.scopeId}
                  placeholder={`${form.scopeType} id`}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      scopeId: event.target.value,
                    }))
                  }
                />
              </div>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="limit-budget">Budget (USD)</Label>
              <Input
                id="limit-budget"
                type="number"
                min="0"
                step="0.01"
                value={form.budget}
                placeholder="No budget"
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    budget: event.target.value,
                  }))
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="limit-concurrency">Max concurrent runs</Label>
              <Input
                id="limit-concurrency"
                type="number"
                min="0"
                value={form.concurrency}
                placeholder="Unlimited"
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    concurrency: event.target.value,
                  }))
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="limit-timeout">Timeout (ms)</Label>
              <Input
                id="limit-timeout"
                type="number"
                min="0"
                value={form.timeout}
                placeholder="Runtime default"
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    timeout: event.target.value,
                  }))
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="limit-retries">Max retries</Label>
              <Input
                id="limit-retries"
                type="number"
                min="0"
                value={form.retries}
                placeholder="Runtime default"
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    retries: event.target.value,
                  }))
                }
              />
            </div>
          </div>
          <Button
            className="justify-self-start"
            onClick={saveLimit}
            disabled={
              busy || (form.scopeType !== "global" && !form.scopeId.trim())
            }
          >
            {busy ? (
              <LoaderCircleIcon className="animate-spin" />
            ) : (
              <SaveIcon />
            )}{" "}
            Save limit
          </Button>
        </div>
        <div className="mt-4 grid gap-2">
          {limits === null ? (
            <p className="text-sm text-muted-foreground">Loading limits…</p>
          ) : limits.length ? (
            limits.map((item) => (
              <div
                key={item.id}
                className="flex items-start justify-between gap-3 rounded-xl border px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Badge tone="violet">{item.scopeType}</Badge>
                    {item.scopeId ? (
                      <code className="truncate text-xs">{item.scopeId}</code>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {item.budgetUsd !== null
                      ? money(item.budgetUsd)
                      : "No budget"}{" "}
                    · {item.maxConcurrency ?? "∞"} concurrent ·{" "}
                    {item.timeoutMs ?? "default"} ms ·{" "}
                    {item.maxRetries ?? "default"} retries
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Delete ${item.scopeType} limit`}
                  disabled={busy}
                  onClick={async () => {
                    await api.deleteGatewayLimit(item.id);
                    await load();
                  }}
                >
                  <Trash2Icon />
                </Button>
              </div>
            ))
          ) : (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
              No limits configured. Runs use the runtime defaults.
            </p>
          )}
        </div>
      </Card>

      <Card className="h-fit p-5">
        <div className="mb-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <TimerResetIcon className="size-4 text-primary" /> History retention
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            The window is stored with the next limit you save and drives the
            cleanup below.
          </p>
        </div>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="retention-days">Keep history for (days)</Label>
            <Input
              id="retention-days"
              type="number"
              min="1"
              value={retention}
              onChange={(event) => setRetention(event.target.value)}
            />
          </div>
          <Button variant="outline" onClick={applyRetention} disabled={busy}>
            {busy ? <LoaderCircleIcon className="animate-spin" /> : null}{" "}
            Preview and remove expired history
          </Button>
          <p className="text-xs text-muted-foreground">
            Only terminal conversations older than the window are removed.
            Active history and ticket summaries remain.
          </p>
        </div>
      </Card>
    </div>
  );
}
