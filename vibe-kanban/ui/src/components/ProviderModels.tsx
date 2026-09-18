import { useState } from "react";
import {
  DownloadCloudIcon,
  LoaderCircleIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api";
import type { GatewayModel, GatewayProvider } from "../types/gateway";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Upstream = {
  id: string;
  displayName: string;
  contextWindow: number | null;
  ownedBy: string;
  imported: boolean;
};

/** A model id is easy to get subtly wrong by hand, so the local id is derived from what the provider calls it. */
function localId(providerId: string, upstreamId: string) {
  const slug = upstreamId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${providerId}-${slug}`.slice(0, 80);
}

/**
 * The models a provider actually serves. Typing an upstream id from memory is how a healthy provider ends up pointed at
 * a model it does not have, so the list is asked for and the person only picks from it.
 */
export function ProviderModels({
  provider,
  models,
  onError,
  onChanged,
}: {
  provider: GatewayProvider;
  models: GatewayModel[];
  onError: (message: string | null) => void;
  onChanged: () => Promise<void> | void;
}) {
  const [available, setAvailable] = useState<Upstream[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState("");

  const discover = async () => {
    setBusy(true);
    try {
      const found = await api.upstreamModels(provider.id);
      setAvailable(found);
      setSelected(new Set());
      if (!found.length)
        toast.info("The provider listed no models", {
          description: "Add one by its id instead.",
        });
      onError(null);
    } catch (error) {
      setAvailable([]);
      onError(
        error instanceof Error
          ? error.message
          : "Could not read the provider's model list",
      );
    } finally {
      setBusy(false);
    }
  };

  const importModels = async (ids: string[]) => {
    if (!ids.length) return;
    setBusy(true);
    try {
      for (const upstreamId of ids) {
        const entry = available?.find((item) => item.id === upstreamId);
        await api.saveModel({
          id: localId(provider.id, upstreamId),
          providerId: provider.id,
          upstreamId,
          displayName: entry?.displayName || upstreamId,
          capabilities: {
            contextWindow: entry?.contextWindow || 200_000,
            streaming: true,
            tools: true,
            vision: false,
            reasoning: true,
          },
          pricing: null,
          enabled: true,
        } as never);
      }
      toast.success(`${ids.length} model${ids.length === 1 ? "" : "s"} added`, {
        description:
          "They can now be picked in the agent console and on a ticket.",
      });
      setSelected(new Set());
      setManual("");
      await onChanged();
      if (available) await discover();
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Could not add the model",
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async (model: GatewayModel) => {
    if (
      !window.confirm(
        `Remove ${model.displayName}? Routes that use it go with it.`,
      )
    )
      return;
    setBusy(true);
    try {
      await api.deleteModel(model.id);
      await onChanged();
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Could not remove the model",
      );
    } finally {
      setBusy(false);
    }
  };

  const needle = query.trim().toLowerCase();
  const shown = (available || []).filter(
    (item) =>
      !needle ||
      item.id.toLowerCase().includes(needle) ||
      item.displayName.toLowerCase().includes(needle),
  );

  return (
    <div className="mt-3 grid gap-3 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium">Models</span>
        <Button size="sm" variant="outline" disabled={busy} onClick={discover}>
          {busy && !available ? (
            <LoaderCircleIcon className="animate-spin" />
          ) : (
            <DownloadCloudIcon />
          )}{" "}
          {available ? "Refresh list" : "Load from provider"}
        </Button>
      </div>

      {models.length ? (
        <div className="flex flex-wrap gap-1.5">
          {models.map((model) => (
            <span
              key={model.id}
              className="flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]"
            >
              <span className="font-mono">{model.upstreamId}</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-destructive"
                aria-label={`Remove ${model.displayName}`}
                disabled={busy}
                onClick={() => remove(model)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {available ? (
        <div className="grid gap-2 rounded-xl border bg-muted/20 p-2">
          {available.length > 8 ? (
            <div className="flex items-center gap-2 px-1">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <Input
                value={query}
                placeholder={`Search ${available.length} models`}
                className="h-7 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          ) : null}
          <div className="max-h-56 overflow-y-auto">
            {shown.length ? (
              shown.map((item) => {
                const checked = selected.has(item.id);
                return (
                  <label
                    key={item.id}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs",
                      item.imported
                        ? "opacity-60"
                        : checked
                          ? "bg-accent"
                          : "hover:bg-accent/50",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="size-3.5"
                      checked={checked}
                      disabled={item.imported || busy}
                      onChange={(event) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(item.id);
                          else next.delete(item.id);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {item.id}
                    </span>
                    {item.contextWindow ? (
                      <span className="shrink-0 text-muted-foreground">
                        {Math.round(item.contextWindow / 1000)}k
                      </span>
                    ) : null}
                    {item.imported ? <Badge tone="emerald">added</Badge> : null}
                  </label>
                );
              })
            ) : (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                Nothing matches.
              </p>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-[11px] text-muted-foreground">
              {selected.size
                ? `${selected.size} selected`
                : "Pick the models this workspace should offer."}
            </span>
            <Button
              size="sm"
              disabled={busy || !selected.size}
              onClick={() => importModels([...selected])}
            >
              {busy ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : (
                <PlusIcon />
              )}{" "}
              Add selected
            </Button>
          </div>
        </div>
      ) : null}

      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">
          Add a model by id
        </summary>
        <div className="mt-2 flex gap-2">
          <Input
            value={manual}
            placeholder="anthropic/claude-sonnet-4"
            className="h-8 font-mono text-xs"
            onChange={(event) => setManual(event.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !manual.trim()}
            onClick={() => importModels([manual.trim()])}
          >
            Add
          </Button>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          For an endpoint that does not publish a model list.
        </p>
      </details>
    </div>
  );
}
