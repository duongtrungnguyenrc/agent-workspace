import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import {
  ActivityIcon,
  KeyRoundIcon,
  LoaderCircleIcon,
  PlusIcon,
  ServerIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import type { CredentialMetadata } from "../types/workspace";
import type {
  GatewayModel,
  GatewayProvider,
  GatewayRegistry,
  ProviderProtocol,
  ProviderRuntimeEnv,
  ProviderAuthMode,
  ProviderWireApi,
} from "../types/gateway";
import { Badge } from "./Badge";
import { ProviderModels } from "./ProviderModels";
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

/** What each protocol's agent runtimes read, mirrored from the server so the form can prefill. */
const ENV_DEFAULTS: Record<ProviderProtocol, ProviderRuntimeEnv> = {
  "anthropic-compatible": {
    baseUrlVar: "ANTHROPIC_BASE_URL",
    authVar: "ANTHROPIC_AUTH_TOKEN",
    wireApi: "responses",
    auth: "credential",
    extra: {},
  },
  "openai-compatible": {
    baseUrlVar: "OPENAI_BASE_URL",
    authVar: "OPENAI_API_KEY",
    wireApi: "responses",
    auth: "credential",
    extra: {},
  },
  custom: {
    baseUrlVar: "OPENAI_BASE_URL",
    authVar: "OPENAI_API_KEY",
    wireApi: "responses",
    auth: "credential",
    extra: {},
  },
};

const HEALTH_TONE: Record<string, string> = {
  healthy: "emerald",
  degraded: "amber",
  unavailable: "rose",
  unknown: "neutral",
};

/** A readable id derived from the name, so nobody has to invent a slug. */
function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

const emptyProvider = {
  id: "",
  idTouched: false,
  name: "",
  protocol: "openai-compatible" as ProviderProtocol,
  baseUrl: "",
  credentialId: "",
  timeoutMs: 30_000,
  baseUrlVar: ENV_DEFAULTS["openai-compatible"].baseUrlVar,
  authVar: ENV_DEFAULTS["openai-compatible"].authVar,
  wireApi: ENV_DEFAULTS["openai-compatible"].wireApi as ProviderWireApi,
  auth: "credential" as ProviderAuthMode,
  /** Extra variables the runtime needs, each naming a vault credential rather than holding a value. */
  extra: [] as Array<{ variable: string; credentialId: string }>,
  enabled: true,
};

function parseExtra(
  rows: Array<{ variable: string; credentialId: string }>,
) {
  const extra: Record<string, string> = {};
  for (const row of rows) {
    const variable = row.variable.trim().toUpperCase();
    if (!variable) continue;
    if (!row.credentialId)
      throw new Error(`${variable} needs a credential from the vault`);
    extra[variable] = row.credentialId;
  }
  return extra;
}

function formatExtra(extra: Record<string, string>) {
  return Object.entries(extra || {}).map(([variable, credentialId]) => ({
    variable,
    credentialId,
  }));
}

/**
 * Registers the endpoints the agents talk to. A proxy or router that fronts several vendors is an ordinary provider:
 * a base URL, a stored credential, and the environment variable names its runtimes expect.
 */
export function ProvidersPanel({
  credentials,
  onError,
  onCredentialsChanged,
}: {
  credentials: CredentialMetadata[];
  onError: (message: string | null) => void;
  onCredentialsChanged?: () => Promise<void> | void;
}) {
  const [registry, setRegistry] = useState<GatewayRegistry | null>(null);
  const [provider, setProvider] = useState(emptyProvider);
  const [busy, setBusy] = useState<string | null>(null);
  // A provider is useless without its key, so the vault is reachable here rather than only from the Credentials tab.
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState({ label: "", value: "" });

  const load = useCallback(async () => {
    try {
      setRegistry(await api.gatewayRegistry());
      onError(null);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Failed to load the provider registry",
      );
    }
  }, [onError]);

  useEffect(() => {
    load();
  }, [load]);

  const editing = useMemo(
    () => registry?.providers.some((item) => item.id === provider.id) ?? false,
    [provider.id, registry],
  );

  const edit = (item: GatewayProvider) => {
    setProvider({
      id: item.id,
      idTouched: true,
      name: item.name,
      protocol: item.protocol,
      baseUrl: item.baseUrl,
      credentialId: item.credentialRef?.id || "",
      timeoutMs: item.timeoutMs,
      baseUrlVar:
        item.runtimeEnv?.baseUrlVar || ENV_DEFAULTS[item.protocol].baseUrlVar,
      authVar: item.runtimeEnv?.authVar || ENV_DEFAULTS[item.protocol].authVar,
      wireApi: item.runtimeEnv?.wireApi || ENV_DEFAULTS[item.protocol].wireApi,
      auth: item.runtimeEnv?.auth || "credential",
      extra: formatExtra(item.runtimeEnv?.extra || {}),
      enabled: item.enabled,
    });
  };

  const addCredential = async () => {
    setBusy("credential");
    try {
      const saved = await api.saveCredential({
        label: secret.label.trim(),
        secret: secret.value,
      });
      setProvider((current) => ({ ...current, credentialId: saved.id }));
      setSecret({ label: "", value: "" });
      setAdding(false);
      toast.success(`${saved.label} stored`);
      await onCredentialsChanged?.();
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Could not store the credential",
      );
    } finally {
      setBusy(null);
    }
  };

  const saveProvider = async (event: FormEvent) => {
    event.preventDefault();
    setBusy("provider");
    try {
      const body = {
        id: provider.id.trim(),
        name: provider.name.trim(),
        protocol: provider.protocol,
        baseUrl: provider.baseUrl.trim(),
        credentialId: provider.credentialId || null,
        timeoutMs: Number(provider.timeoutMs),
        runtimeEnv: {
          baseUrlVar: provider.baseUrlVar.trim(),
          authVar: provider.authVar.trim(),
          wireApi: provider.wireApi,
          auth: provider.auth,
          extra: parseExtra(provider.extra),
        },
        enabled: provider.enabled,
      };
      if (editing) await api.updateProvider(body.id, body);
      else await api.saveProvider(body as never);
      toast.success(`${body.name} saved`, {
        description:
          "Agent runtimes launched for this provider receive these variables.",
      });
      setProvider(emptyProvider);
      await load();
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Could not save the provider",
      );
    } finally {
      setBusy(null);
    }
  };

  const act = async (item: GatewayProvider, action: "health" | "delete") => {
    if (
      action === "delete" &&
      !window.confirm(`Delete ${item.name}? Its models and routes go with it.`)
    )
      return;
    setBusy(item.id);
    try {
      if (action === "health") {
        const probed = await api.probeProvider(item.id);
        toast[probed.health.status === "healthy" ? "success" : "warning"](
          `${item.name} is ${probed.health.status}`,
          {
            description:
              probed.health.error ||
              probed.health.account ||
              `${probed.health.latencyMs ?? 0} ms`,
          },
        );
      } else {
        await api.deleteProvider(item.id);
        toast.success(`${item.name} deleted`);
      }
      await load();
    } catch (error) {
      onError(
        error instanceof Error ? error.message : `Provider ${action} failed`,
      );
    } finally {
      setBusy(null);
    }
  };

  const modelsOf = (providerId: string) =>
    (registry?.models || []).filter(
      (item: GatewayModel) => item.providerId === providerId,
    );

  return (
    <Card className="p-5">
      <div className="mb-5">
        <h2 className="flex items-center gap-2 font-semibold">
          <ServerIcon className="size-4 text-primary" /> Agent providers
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The endpoints the agents talk to. A proxy or router that fronts
          several vendors is an ordinary provider: give it a base URL, point it
          at a stored credential, and name the environment variables its
          runtimes read. Those variables are what the console runtime is
          launched with, the same way the editor extensions launch the CLI.
        </p>
      </div>

      <div className="grid gap-3">
        {registry?.providers.length ? (
          registry.providers.map((item) => (
            <div className="rounded-xl border p-3" key={item.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="truncate text-sm">{item.name}</strong>
                    <Badge tone={HEALTH_TONE[item.health.status] || "neutral"}>
                      {item.health.status}
                    </Badge>
                    {item.enabled ? null : (
                      <Badge tone="neutral">disabled</Badge>
                    )}
                  </div>
                  <span className="mt-1 block truncate font-mono text-xs text-muted-foreground">
                    {item.baseUrl}
                  </span>
                  <span className="mt-1 block truncate font-mono text-[11px] text-muted-foreground">
                    {item.runtimeEnv?.auth === "account"
                    ? "Claude account on this machine"
                    : `${item.runtimeEnv?.baseUrlVar} · ${item.runtimeEnv?.authVar}`}{" "}
                  · {item.runtimeEnv?.wireApi || "chat"} API
                    {item.credentialRef
                      ? ` · ${item.credentialRef.label}`
                      : " · no credential"}
                  </span>
                  {modelsOf(item.id).length ? null : (
                    <span className="mt-1 flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                      <TriangleAlertIcon className="size-3.5" />
                      No model yet. Until one is added, runs fall back to the
                      agent's own configuration and never reach this provider.
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === item.id}
                    onClick={() => act(item, "health")}
                  >
                    <ActivityIcon /> Check
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => edit(item)}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                    disabled={busy === item.id}
                    onClick={() => act(item, "delete")}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              </div>
              {item.health.checkedAt ? (
                <span className="mt-2 block text-[11px] text-muted-foreground">
                  Checked {formatDate(item.health.checkedAt)}
                </span>
              ) : null}
              <ProviderModels
                provider={item}
                models={modelsOf(item.id)}
                onError={onError}
                onChanged={load}
              />
            </div>
          ))
        ) : (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            No providers yet. Add one below to give the agents somewhere to talk
            to.
          </p>
        )}
      </div>

      <form className="mt-5 grid gap-4 border-t pt-5" onSubmit={saveProvider}>
        <div>
          <h3 className="text-sm font-semibold">
            {editing
              ? `Edit ${provider.name || provider.id}`
              : "Add a provider"}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            The endpoint and the secret it needs. Everything else has a sensible
            default.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">Name</Label>
            <Input
              value={provider.name}
              required
              placeholder="Team router"
              onChange={(event) =>
                setProvider({
                  ...provider,
                  name: event.target.value,
                  id:
                    editing || provider.idTouched
                      ? provider.id
                      : slugify(event.target.value),
                })
              }
            />
          </div>
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">Id</Label>
            <Input
              value={provider.id}
              required
              readOnly={editing}
              placeholder="team-router"
              className="font-mono text-xs"
              onChange={(event) =>
                setProvider({
                  ...provider,
                  id: event.target.value,
                  idTouched: true,
                })
              }
            />
          </div>
          <div className="grid content-start gap-1.5 sm:col-span-2">
            <Label className="text-xs text-muted-foreground">Base URL</Label>
            <Input
              value={provider.baseUrl}
              required
              placeholder="https://router.internal/v1"
              className="font-mono text-xs"
              onChange={(event) =>
                setProvider({ ...provider, baseUrl: event.target.value })
              }
            />
          </div>
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">Protocol</Label>
            <Select
              value={provider.protocol}
              onValueChange={(value) => {
                const protocol = value as ProviderProtocol;
                const defaults = ENV_DEFAULTS[protocol];
                setProvider((current) => ({
                  ...current,
                  protocol,
                  baseUrlVar: defaults.baseUrlVar,
                  authVar: defaults.authVar,
                  wireApi: defaults.wireApi,
                }));
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="openai-compatible">
                  OpenAI compatible
                </SelectItem>
                <SelectItem value="anthropic-compatible">
                  Anthropic compatible
                </SelectItem>
                <SelectItem value="custom">Custom</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">API surface</Label>
            <Select value={provider.wireApi} onValueChange={(value) => setProvider({ ...provider, wireApi: value as ProviderWireApi })}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="responses">Responses</SelectItem>
                <SelectItem value="chat">Chat completions</SelectItem>
              </SelectContent>
            </Select>
            <span className="text-[11px] text-muted-foreground">What the endpoint serves. Codex is launched against this surface directly.</span>
          </div>
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">Authentication</Label>
            <Select
              value={provider.auth}
              onValueChange={(value) =>
                setProvider((current) => ({
                  ...current,
                  auth: value as ProviderAuthMode,
                  // A Claude account only exists on the Anthropic protocol, and it needs no stored key.
                  protocol: value === "account" ? "anthropic-compatible" : current.protocol,
                  baseUrl: value === "account" && !current.baseUrl.trim() ? "https://api.anthropic.com" : current.baseUrl,
                  credentialId: value === "account" ? "" : current.credentialId,
                }))
              }
            >
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="credential">API key from the vault</SelectItem>
                <SelectItem value="account">Claude account on this machine</SelectItem>
              </SelectContent>
            </Select>
            <span className="text-[11px] text-muted-foreground">
              {provider.auth === "account"
                ? "The agent uses the sign-in Claude Code already has. Run `claude auth login` once in a terminal, then press Check."
                : "The key is stored encrypted and injected only while a run is starting."}
            </span>
          </div>
          {provider.auth === "account" ? null : (
          <div className="grid content-start gap-1.5">
            <Label className="text-xs text-muted-foreground">Credential</Label>
            {adding ? (
              <div className="grid gap-2 rounded-lg border bg-muted/20 p-2">
                <Input
                  value={secret.label}
                  placeholder="Label, such as Router key"
                  className="h-8 text-xs"
                  onChange={(event) =>
                    setSecret({ ...secret, label: event.target.value })
                  }
                />
                <Input
                  value={secret.value}
                  type="password"
                  autoComplete="off"
                  placeholder="Paste the key"
                  className="h-8 text-xs"
                  onChange={(event) =>
                    setSecret({ ...secret, value: event.target.value })
                  }
                />
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      busy === "credential" ||
                      !secret.label.trim() ||
                      !secret.value.trim()
                    }
                    onClick={addCredential}
                  >
                    {busy === "credential" ? (
                      <LoaderCircleIcon className="animate-spin" />
                    ) : (
                      <KeyRoundIcon />
                    )}{" "}
                    Store it
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setAdding(false);
                      setSecret({ label: "", value: "" });
                    }}
                  >
                    Cancel
                  </Button>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  Encrypted here and never shown again, the same vault the
                  Credentials tab manages.
                </span>
              </div>
            ) : (
              <div className="flex gap-2">
                <Select
                  value={provider.credentialId || "__none__"}
                  onValueChange={(value) =>
                    setProvider({
                      ...provider,
                      credentialId: value === "__none__" ? "" : value,
                    })
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">No credential</SelectItem>
                    {credentials.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label="Add a credential"
                  onClick={() => setAdding(true)}
                >
                  <PlusIcon />
                </Button>
              </div>
            )}
          </div>
          )}
        </div>

        <details className="rounded-lg border bg-muted/10 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium">How the agent runtime reaches this provider</summary>
          <p className="mt-2 text-[11px] text-muted-foreground">
            The runtime is launched with the endpoint in <code className="font-mono">{provider.baseUrlVar}</code> and the credential in{" "}
            <code className="font-mono">{provider.authVar}</code>, which is what this protocol expects. A proxy that needs different names can be given them through the API.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label className="text-xs text-muted-foreground">Timeout (ms)</Label>
              <Input type="number" min={1000} max={300000} value={provider.timeoutMs} onChange={(event) => setProvider({ ...provider, timeoutMs: Number(event.target.value) })} />
            </div>
            <div className="grid content-start gap-1.5 sm:col-span-2">
              <Label className="text-xs text-muted-foreground">Extra variables</Label>
              {/*
                A variable name and the credential holding its value. Nothing is typed in here that ends up in
                the database: whether a given deployment treats its organisation id as a secret is not something
                this form can know, so all of them go in the vault and none of them are stored in the clear.
              */}
              {provider.extra.map((row, index) => (
                <div className="flex items-center gap-2" key={index}>
                  <Input
                    value={row.variable}
                    placeholder="ROUTER_PROFILE"
                    className="font-mono text-xs"
                    onChange={(event) =>
                      setProvider({
                        ...provider,
                        extra: provider.extra.map((item, at) =>
                          at === index
                            ? { ...item, variable: event.target.value.toUpperCase() }
                            : item,
                        ),
                      })
                    }
                  />
                  <Select
                    value={row.credentialId || "__none__"}
                    onValueChange={(value) =>
                      setProvider({
                        ...provider,
                        extra: provider.extra.map((item, at) =>
                          at === index
                            ? { ...item, credentialId: value === "__none__" ? "" : value }
                            : item,
                        ),
                      })
                    }
                  >
                    <SelectTrigger className="w-48 text-xs">
                      <SelectValue placeholder="From the vault" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">From the vault…</SelectItem>
                      {credentials.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remove ${row.variable || "this variable"}`}
                    onClick={() =>
                      setProvider({
                        ...provider,
                        extra: provider.extra.filter((_, at) => at !== index),
                      })
                    }
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="justify-self-start"
                onClick={() =>
                  setProvider({
                    ...provider,
                    extra: [...provider.extra, { variable: "", credentialId: "" }],
                  })
                }
              >
                Add a variable
              </Button>
              <span className="text-[11px] text-muted-foreground">
                The runtime is launched with these. Their values come from the credential vault and are never
                written to this workspace's database, whatever they hold.
              </span>
            </div>
          </div>
        </details>

        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch
              checked={provider.enabled}
              onCheckedChange={(checked) =>
                setProvider({ ...provider, enabled: checked })
              }
            />{" "}
            Enabled
          </label>
          <div className="flex gap-2">
            {editing ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => setProvider(emptyProvider)}
              >
                Cancel
              </Button>
            ) : null}
            <Button type="submit" disabled={busy === "provider"}>
              <PlusIcon /> {editing ? "Save provider" : "Add provider"}
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}
