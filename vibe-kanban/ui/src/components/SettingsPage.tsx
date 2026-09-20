import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ArrowLeftIcon,
  CheckCircle2Icon,
  GaugeIcon,
  KeyRoundIcon,
  LoaderCircleIcon,
  LockKeyholeIcon,
  NetworkIcon,
  UsersIcon,
  RefreshCwIcon,
  RotateCcwKeyIcon,
  SaveIcon,
  ServerIcon,
  ShieldAlertIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import type { CredentialMetadata, SecuritySettings } from "../types/workspace";
import { Badge } from "./Badge";
import { GatewayLimitsPanel } from "./GatewayLimitsPanel";
import { PeoplePanel } from "./PeoplePanel";
import { NetworkPanel } from "./NetworkPanel";
import { PeersPanel } from "./PeersPanel";
import { SharePanel } from "./SharePanel";
import { ProvidersPanel } from "./ProvidersPanel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Props = {
  tab: string;
  onTabChange: (tab: string) => void;
  onBack: () => void;
  onError: (message: string | null) => void;
  onLogout: () => void;
};

export function SettingsPage({
  tab,
  onTabChange,
  onBack,
  onError,
  onLogout,
}: Props) {
  const [settings, setSettings] = useState<SecuritySettings | null>(null);
  // A workspace picked from the nearby list, handed to the pairing form below it.
  const [pairWith, setPairWith] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [credentialBusy, setCredentialBusy] = useState<string | null>(null);
  const [network, setNetwork] = useState({
    lanEnabled: false,
    bindHost: "0.0.0.0",
    sessionTtlHours: 12,
    allowedOrigins: "",
    password: "",
  });
  const [credential, setCredential] = useState({
    id: "",
    label: "",
    secret: "",
  });

  const load = useCallback(async () => {
    try {
      const value = await api.securitySettings();
      setSettings(value);
      setNetwork({
        lanEnabled: value.lanEnabled,
        bindHost: value.bindHost,
        sessionTtlHours: value.sessionTtlHours,
        allowedOrigins: value.allowedOrigins.join(", "),
        password: "",
      });
      onError(null);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Failed to load security settings",
      );
    }
  }, [onError]);

  useEffect(() => {
    load();
  }, [load]);

  const saveNetwork = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await api.saveSecuritySettings({
        lanEnabled: network.lanEnabled,
        bindHost: network.bindHost,
        sessionTtlHours: network.sessionTtlHours,
        allowedOrigins: network.allowedOrigins
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
        ...(network.password ? { password: network.password } : {}),
      });
      toast.success("Security settings saved", {
        description:
          "Restart Vibe Kanban to apply listener and session-policy changes.",
      });
      if (network.password && settings?.lanEnabled) {
        onLogout();
        return;
      }
      await load();
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Could not save security settings",
      );
    } finally {
      setSaving(false);
    }
  };

  const saveCredential = async (event: FormEvent) => {
    event.preventDefault();
    setCredentialBusy(credential.id || "new");
    try {
      await api.saveCredential({
        ...credential,
        id: credential.id || undefined,
      });
      setCredential({ id: "", label: "", secret: "" });
      toast.success("Credential encrypted and saved");
      await load();
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Could not save credential",
      );
    } finally {
      setCredentialBusy(null);
    }
  };

  const actOnCredential = async (
    item: CredentialMetadata,
    action: "test" | "delete",
  ) => {
    if (
      action === "delete" &&
      !window.confirm(
        `Delete ${item.label}? Providers using it will stop working.`,
      )
    )
      return;
    setCredentialBusy(item.id);
    try {
      if (action === "test") {
        await api.testCredential(item.id);
        toast.success(`${item.label} decrypted successfully`);
      } else {
        await api.deleteCredential(item.id);
        toast.success(`${item.label} deleted`);
      }
      await load();
    } catch (error) {
      onError(
        error instanceof Error ? error.message : `Credential ${action} failed`,
      );
    } finally {
      setCredentialBusy(null);
    }
  };

  if (!settings)
    return (
      <div className="grid gap-4">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );

  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 h-7 px-2"
            onClick={onBack}
          >
            <ArrowLeftIcon /> Board
          </Button>
          <h1 className="mt-2 mb-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <LockKeyholeIcon className="size-5 text-primary" /> Settings
          </h1>
          <p className="m-0 max-w-3xl text-sm leading-6 text-muted-foreground">
            The providers your agents talk to, the secrets behind them, the
            budgets they run under, who may reach this workspace, and what has
            happened recently.
          </p>
        </div>
        {settings.lanEnabled ? (
          <Button
            variant="outline"
            onClick={async () => {
              await api.logout();
              onLogout();
            }}
          >
            <LockKeyholeIcon /> Sign out
          </Button>
        ) : null}
      </header>

      <Tabs value={tab} onValueChange={onTabChange} className="min-w-0">
        <TabsList
          variant="line"
          className="mb-2 w-full justify-start overflow-x-auto"
        >
          <TabsTrigger value="providers" className="flex-none">
            <ServerIcon className="size-4" /> Providers
          </TabsTrigger>
          <TabsTrigger value="credentials" className="flex-none">
            <KeyRoundIcon className="size-4" /> Credentials
            {settings.credentials.length ? (
              <Badge tone="neutral" className="ml-1 px-1.5 py-0 text-[10px]">
                {settings.credentials.length}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="limits" className="flex-none">
            <GaugeIcon className="size-4" /> Limits &amp; retention
          </TabsTrigger>
          <TabsTrigger value="access" className="flex-none">
            <NetworkIcon className="size-4" /> Network &amp; access
          </TabsTrigger>
          <TabsTrigger value="people" className="flex-none">
            <UsersIcon className="size-4" /> People
          </TabsTrigger>
          <TabsTrigger value="activity" className="flex-none">
            <ShieldAlertIcon className="size-4" /> Sessions &amp; activity
            {settings.sessions.length ? (
              <Badge tone="neutral" className="ml-1 px-1.5 py-0 text-[10px]">
                {settings.sessions.length}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="providers">
          <ProvidersPanel
            credentials={settings.credentials}
            onError={onError}
            onCredentialsChanged={load}
          />
        </TabsContent>

        <TabsContent value="credentials">
          <Card className="p-5">
            <div className="mb-5 flex items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 font-semibold">
                  <KeyRoundIcon className="size-4 text-primary" /> Credential
                  vault
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Secrets are encrypted server-side. Only the label and masked
                  hint return to this page.
                </p>
              </div>
              <Badge
                tone={
                  !settings.vault.valid
                    ? "rose"
                    : settings.vault.available
                      ? "emerald"
                      : "orange"
                }
              >
                {!settings.vault.valid
                  ? "key mismatch"
                  : settings.vault.available
                    ? `${settings.vault.source} key`
                    : "key created on first save"}
              </Badge>
            </div>
            {settings.vault.error ? (
              <p className="mb-4 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                {settings.vault.error}
              </p>
            ) : null}
            <form
              className="grid gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
              onSubmit={saveCredential}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="credential-label">Label</Label>
                <Input
                  id="credential-label"
                  placeholder="OpenAI production"
                  value={credential.label}
                  onChange={(event) =>
                    setCredential((value) => ({
                      ...value,
                      label: event.target.value,
                    }))
                  }
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="credential-secret">
                  {credential.id ? "Replacement secret" : "Secret"}
                </Label>
                <Input
                  id="credential-secret"
                  type="password"
                  autoComplete="off"
                  placeholder="Stored once, never shown again"
                  value={credential.secret}
                  onChange={(event) =>
                    setCredential((value) => ({
                      ...value,
                      secret: event.target.value,
                    }))
                  }
                />
              </div>
              <Button
                type="submit"
                disabled={
                  !credential.label ||
                  !credential.secret ||
                  Boolean(credentialBusy)
                }
              >
                {credentialBusy ? (
                  <LoaderCircleIcon className="animate-spin" />
                ) : (
                  <SaveIcon />
                )}{" "}
                {credential.id ? "Replace" : "Add"}
              </Button>
            </form>
            <div className="mt-4 grid gap-2">
              {settings.credentials.length ? (
                settings.credentials.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <strong className="truncate text-sm">
                          {item.label}
                        </strong>
                        <Badge tone="emerald">Encrypted v{item.version}</Badge>
                      </div>
                      <p className="mt-1 font-mono text-xs text-muted-foreground">
                        {item.hint} · updated {formatDate(item.updatedAt)}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={Boolean(credentialBusy)}
                        onClick={() => actOnCredential(item, "test")}
                      >
                        <CheckCircle2Icon /> Test
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={Boolean(credentialBusy)}
                        onClick={() =>
                          setCredential({
                            id: item.id,
                            label: item.label,
                            secret: "",
                          })
                        }
                      >
                        <RefreshCwIcon /> Replace
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${item.label}`}
                        disabled={Boolean(credentialBusy)}
                        onClick={() => actOnCredential(item, "delete")}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No provider credentials are stored.
                </p>
              )}
            </div>
            <div className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-orange-500/20 bg-orange-500/5 px-4 py-3">
              <div>
                <strong className="text-sm">
                  Rotate the file-backed master key
                </strong>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Back up the current database and key together first.
                  Environment-managed keys rotate externally.
                </p>
              </div>
              <Button
                variant="outline"
                disabled={
                  !settings.vault.available ||
                  settings.vault.source !== "file" ||
                  Boolean(credentialBusy)
                }
                onClick={async () => {
                  if (
                    !window.confirm(
                      "Rotate the master key now? Keep a coordinated backup before continuing.",
                    )
                  )
                    return;
                  setCredentialBusy("rotate");
                  try {
                    await api.rotateCredentials();
                    toast.success("Master key rotated");
                    await load();
                  } catch (error) {
                    onError(
                      error instanceof Error
                        ? error.message
                        : "Rotation failed",
                    );
                  } finally {
                    setCredentialBusy(null);
                  }
                }}
              >
                <RotateCcwKeyIcon /> Rotate
              </Button>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="limits">
          <GatewayLimitsPanel onError={onError} />
        </TabsContent>

        <TabsContent value="people">
          <PeoplePanel onError={onError} />
        </TabsContent>

        <TabsContent
          value="access"
          className="grid grid-cols-[minmax(0,1fr)] gap-5"
        >
          <NetworkPanel onError={onError} onPair={setPairWith} />
          <PeersPanel onError={onError} pairWith={pairWith} />
          <SharePanel onError={onError} />
          <Card className="p-5">
            <div className="mb-5">
              <h2 className="flex items-center gap-2 font-semibold">
                <NetworkIcon className="size-4 text-primary" /> Network &
                authentication
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Loopback is the safe default. LAN changes require a restart and
                authentication protects API, proxy, agent controls, and realtime
                connections.
              </p>
            </div>
            <form className="grid gap-4" onSubmit={saveNetwork}>
              <div className="flex items-center justify-between gap-4 rounded-xl border p-4">
                <div>
                  <Label htmlFor="lan-mode" className="font-semibold">
                    Enable LAN mode
                  </Label>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Requires a password of at least 12 characters before
                    non-loopback binding is allowed.
                  </p>
                </div>
                <Switch
                  id="lan-mode"
                  checked={network.lanEnabled}
                  onCheckedChange={(checked) =>
                    setNetwork((value) => ({ ...value, lanEnabled: checked }))
                  }
                />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="bind-host">Bind host</Label>
                  <Input
                    id="bind-host"
                    value={network.bindHost}
                    onChange={(event) =>
                      setNetwork((value) => ({
                        ...value,
                        bindHost: event.target.value,
                      }))
                    }
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="session-ttl">Session lifetime (hours)</Label>
                  <Input
                    id="session-ttl"
                    type="number"
                    min={1}
                    max={168}
                    value={network.sessionTtlHours}
                    onChange={(event) =>
                      setNetwork((value) => ({
                        ...value,
                        sessionTtlHours: Number(event.target.value),
                      }))
                    }
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="allowed-origins">
                  Additional allowed origins
                </Label>
                <Input
                  id="allowed-origins"
                  placeholder="https://kanban.example.test"
                  value={network.allowedOrigins}
                  onChange={(event) =>
                    setNetwork((value) => ({
                      ...value,
                      allowedOrigins: event.target.value,
                    }))
                  }
                />
                <span className="text-xs text-muted-foreground">
                  Comma-separated exact origins. Same-host browser requests are
                  always accepted.
                </span>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="new-password">
                  {settings.authConfigured
                    ? "Replace workspace password"
                    : "Workspace password"}
                </Label>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    settings.authConfigured
                      ? "Leave blank to keep the current password"
                      : "At least 12 characters"
                  }
                  value={network.password}
                  onChange={(event) =>
                    setNetwork((value) => ({
                      ...value,
                      password: event.target.value,
                    }))
                  }
                />
                {settings.authConfigured ? (
                  <span className="text-xs text-orange-700 dark:text-orange-300">
                    Replacing the password revokes every active session.
                  </span>
                ) : null}
              </div>
              <Button className="justify-self-start" disabled={saving}>
                <SaveIcon /> {saving ? "Saving..." : "Save security settings"}
              </Button>
            </form>
          </Card>
        </TabsContent>

        <TabsContent value="activity" className="grid gap-5 xl:grid-cols-2">
          <Card className="p-5">
            <h2 className="flex items-center gap-2 font-semibold">
              <ShieldAlertIcon className="size-4 text-primary" /> Active
              sessions
            </h2>
            <div className="mt-4 grid gap-2">
              {settings.sessions.length ? (
                settings.sessions.map((session) => (
                  <div key={session.id} className="rounded-xl border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <strong className="block truncate font-mono text-xs">
                          {session.id}
                        </strong>
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {session.remoteAddress || "unknown address"} · seen{" "}
                          {formatDate(session.lastSeenAt)}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          if (!window.confirm("Revoke this session?")) return;
                          await api.revokeSession(session.id);
                          await load();
                        }}
                      >
                        Revoke
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No stored LAN sessions. Loopback access does not create
                  sessions.
                </p>
              )}
            </div>
          </Card>
          <Card className="p-5">
            <h2 className="font-semibold">Security activity</h2>
            <div className="mt-4 grid gap-2">
              {settings.audit.length ? (
                settings.audit.slice(0, 12).map((event) => (
                  <div
                    key={event.id}
                    className="flex items-start justify-between gap-3 border-b py-2 last:border-0"
                  >
                    <div>
                      <strong className="block text-xs">{event.action}</strong>
                      <span className="text-xs text-muted-foreground">
                        {event.remote_address || "local"}
                      </span>
                    </div>
                    <div className="text-right">
                      <Badge
                        tone={
                          event.status === "failed" ||
                          event.status === "blocked"
                            ? "rose"
                            : "emerald"
                        }
                      >
                        {event.status}
                      </Badge>
                      <span className="mt-1 block text-[11px] text-muted-foreground">
                        {formatDate(event.created_at)}
                      </span>
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No security events yet.
                </p>
              )}
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </section>
  );
}
