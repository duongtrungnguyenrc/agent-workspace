import { useCallback, useEffect, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  GlobeIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { mutedTextClass } from "../lib/styles";
import { acquireSocket } from "../lib/socket";
import type { TunnelSettings, TunnelState } from "../types/workspace";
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
import { Badge } from "./Badge";
import { QrCode } from "./QrCode";

function CopyRow({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Input
        readOnly
        value={url}
        className="font-mono text-xs"
        onFocus={(event) => event.currentTarget.select()}
      />
      <Button
        size="sm"
        variant={copied ? "outline" : "default"}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          } catch {
            /* A browser that refuses the clipboard still shows the link. */
          }
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />} {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

/**
 * A public address for this workspace, so someone can join from a phone on mobile data without anyone touching a
 * router. The provider runs on this machine and dials out; the server keeps listening on loopback either way.
 */
export function SharePanel({
  onError,
  onShared,
}: {
  onError: (message: string | null) => void;
  /** So the rest of the interface can build join links against the public address. */
  onShared?: (url: string | null) => void;
}) {
  const [settings, setSettings] = useState<TunnelSettings | null>(null);
  const [provider, setProvider] = useState<string>("cloudflared");
  const [manualUrl, setManualUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);

  const apply = useCallback(
    (state: TunnelState) => {
      setSettings((current) => (current ? { ...current, ...state } : current));
      onShared?.(state.status === "live" ? state.url : null);
    },
    [onShared],
  );

  const load = useCallback(async () => {
    try {
      const next = await api.tunnel();
      setSettings(next);
      if (next.provider) setProvider(next.provider);
      else {
        const first = next.providers.find((item) => item.installed);
        if (first) setProvider(first.id);
      }
      onShared?.(next.status === "live" ? next.url : null);
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to read sharing");
    }
  }, [onError, onShared]);

  useEffect(() => {
    load();
  }, [load]);

  // A tunnel that dies on its own is news, so the panel does not keep showing an address nobody can reach.
  useEffect(() => {
    const handle = acquireSocket();
    const onInstall = (progress: {
      stage: string;
      message: string;
      percent?: number;
    }) => {
      const done =
        progress.stage === "installed" || progress.stage === "failed";
      setInstalling(
        done
          ? null
          : progress.percent !== undefined
            ? `${progress.message} (${progress.percent}%)`
            : progress.message,
      );
      if (progress.stage === "failed") onError(progress.message);
      if (done) void load();
    };
    handle.socket.on("tunnel:changed", apply);
    handle.socket.on("tunnel:install", onInstall);
    return () => {
      handle.socket.off("tunnel:changed", apply);
      handle.socket.off("tunnel:install", onInstall);
      handle.release();
    };
  }, [apply, load, onError]);

  if (!settings) return null;
  const live = settings.status === "live" && settings.url;
  const chosen = settings.providers.find((item) => item.id === provider);

  return (
    <Card className="gap-5 p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <GlobeIcon className="size-4 text-primary" /> Share this workspace
        </h2>
        <p className={`mt-1 ${mutedTextClass}`}>
          Gives this workspace an address anyone you invite can open from
          anywhere — a phone on mobile data, a laptop in another office. The
          provider runs on this machine and dials out, so no port is forwarded
          and no firewall rule is opened.
        </p>
      </div>

      {!settings.authConfigured ? (
        <p className="m-0 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
          Set a workspace password under Network &amp; access first. An address
          on the public internet without one would let anybody in.
        </p>
      ) : null}

      {live ? (
        <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
          <div className="mx-auto rounded-xl border bg-white p-2 sm:mx-0">
            <QrCode value={settings.url!} size={148} title="This workspace" />
          </div>
          <div className="grid content-start gap-2">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <Badge tone="emerald">Live</Badge>
              {settings.providers.find((item) => item.id === settings.provider)
                ?.label || settings.provider}
            </span>
            <CopyRow url={settings.url!} />
            <p className={mutedTextClass}>
              Scanning this opens the workspace. Someone still needs an invite
              link to get in — make one under People, where the QR carries the
              invite with it.
            </p>
            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    apply(await api.stopTunnel());
                    onError(null);
                    await load();
                  } catch (err) {
                    onError(
                      err instanceof Error
                        ? err.message
                        : "Could not stop sharing",
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Stop sharing
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-3 rounded-xl border p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label className="text-xs text-muted-foreground">How</Label>
              <Select value={provider} onValueChange={setProvider}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {settings.providers.map((item) => (
                    // Picking one that is not here yet is how you get to the offer to install it, so nothing
                    // is disabled: a list you cannot choose from is a dead end.
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                      {item.installed || item.id === "manual"
                        ? ""
                        : " · not installed yet"}
                    </SelectItem>
                  ))}
                  <SelectItem value="manual">
                    An address I already have
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            {provider === "manual" ? (
              <div className="grid content-start gap-1.5">
                <Label className="text-xs text-muted-foreground">Address</Label>
                <Input
                  value={manualUrl}
                  onChange={(event) => setManualUrl(event.target.value)}
                  placeholder="https://work.example.com"
                  className="font-mono text-xs"
                />
              </div>
            ) : null}
          </div>
          {chosen && !chosen.installed && provider !== "manual" ? (
            <div className="grid gap-2 rounded-lg border bg-muted/30 p-3">
              <span className="text-xs font-semibold">
                {chosen.label} is not on this machine yet.
              </span>
              {chosen.installable ? (
                <>
                  <p className="m-0 text-xs text-muted-foreground">
                    It can be fetched into this workspace&apos;s own folder —
                    nothing is installed system-wide, nothing needs a password,
                    and removing it is deleting a file. It comes from{" "}
                    <code className="font-mono text-[11px] break-all">
                      {chosen.source}
                    </code>
                    .
                  </p>
                  {installing ? (
                    <p className="m-0 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <LoaderCircleIcon className="size-3.5 animate-spin" />
                      {installing}
                    </p>
                  ) : null}
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || Boolean(installing)}
                      onClick={async () => {
                        setInstalling("Starting…");
                        try {
                          // It answers as soon as the download begins; the rest arrives on the socket.
                          await api.installTunnelProvider(provider);
                          onError(null);
                        } catch (err) {
                          setInstalling(null);
                          onError(
                            err instanceof Error
                              ? err.message
                              : `Could not install ${chosen.label}`,
                          );
                        }
                      }}
                    >
                      <DownloadIcon /> Install {chosen.label}
                    </Button>
                  </div>
                </>
              ) : (
                <p className="m-0 text-xs text-muted-foreground">
                  It has to be installed on the system itself: {chosen.install}.{" "}
                  {chosen.manual ? (
                    <a
                      className="underline"
                      href={chosen.manual}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Instructions
                    </a>
                  ) : null}
                </p>
              )}
            </div>
          ) : null}
          {chosen?.managed ? (
            <p className="m-0 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge tone="sky">In this workspace</Badge>
              {chosen.label} was fetched here rather than installed on the
              system.
              <button
                type="button"
                className="underline"
                onClick={async () => {
                  await api
                    .uninstallTunnelProvider(provider)
                    .catch(() => undefined);
                  await load();
                }}
              >
                Remove it
              </button>
            </p>
          ) : null}
          {provider === "manual" ? (
            <p className="m-0 text-xs text-muted-foreground">
              A reverse proxy, a VPN, or a tunnel this does not know about. It
              must be https, because sessions and invite links travel over it.
            </p>
          ) : null}
          {settings.error ? (
            <p className="m-0 text-xs text-destructive">{settings.error}</p>
          ) : null}
          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={busy || !settings.authConfigured}
              onClick={async () => {
                setBusy(true);
                try {
                  const state = await api.startTunnel(
                    provider,
                    provider === "manual" ? manualUrl : undefined,
                  );
                  apply(state);
                  onError(state.error || null);
                  await load();
                } catch (err) {
                  onError(
                    err instanceof Error
                      ? err.message
                      : "Could not start sharing",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : (
                <GlobeIcon />
              )}
              {busy ? "Starting…" : "Start sharing"}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
