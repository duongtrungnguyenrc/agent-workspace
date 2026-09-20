import { useCallback, useEffect, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  PlugZapIcon,
  RadarIcon,
  WifiIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { mutedTextClass } from "../lib/styles";
import { acquireSocket } from "../lib/socket";
import type { DiscoveredPeer, DiscoverySettings } from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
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

function PeerRow({
  peer,
  onPair,
}: {
  peer: DiscoveredPeer;
  /** Pairing starts from here, so nobody has to copy an address by hand. */
  onPair?: (url: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-3 py-2">
      <div className="min-w-0">
        <strong className="block truncate text-sm font-semibold">
          {peer.name}
        </strong>
        <span className="block truncate font-mono text-[11px] text-muted-foreground">
          {/* What it is called, then where it happens to be — in that order, because only the first one lasts. */}
          {peer.code ? `${peer.code} · ` : ""}
          {peer.url}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {peer.requiresInvite ? <Badge tone="neutral">Invite only</Badge> : null}
        {onPair ? (
          <Button size="sm" variant="outline" onClick={() => onPair(peer.url)}>
            <PlugZapIcon /> Pair
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" asChild>
          <a href={peer.url} target="_blank" rel="noreferrer">
            <ExternalLinkIcon /> Open
          </a>
        </Button>
      </div>
    </div>
  );
}

/**
 * Working together over the local network, which needs no tunnel: everyone is already on the same wire. What is
 * missing is knowing the address, so this shows it with a QR, and lists the other workspaces that are saying where
 * they are.
 */
export function NetworkPanel({
  onError,
  onPair,
}: {
  onError: (message: string | null) => void;
  onPair?: (url: string) => void;
}) {
  const [settings, setSettings] = useState<DiscoverySettings | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.discovery();
      setSettings(next);
      setName(next.name);
      onError(null);
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Failed to read the network",
      );
    }
  }, [onError]);

  useEffect(() => {
    load();
  }, [load]);

  // A workspace appearing or going quiet is news the server already knows about.
  useEffect(() => {
    const handle = acquireSocket();
    const onChanged = (payload: { peers: DiscoveredPeer[] }) =>
      setSettings((current) =>
        current ? { ...current, peers: payload?.peers || [] } : current,
      );
    handle.socket.on("discovery:changed", onChanged);
    return () => {
      handle.socket.off("discovery:changed", onChanged);
      handle.release();
    };
  }, []);

  if (!settings) return null;

  const save = async (body: { name?: string; enabled?: boolean }) => {
    setBusy(true);
    try {
      setSettings(await api.saveDiscovery(body));
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
      load();
    }
  };

  return (
    <Card className="gap-5 p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <WifiIcon className="size-4 text-primary" /> On this network
        </h2>
        <p className={`mt-1 ${mutedTextClass}`}>
          Anyone on the same wifi can reach this workspace directly — no tunnel,
          no router, nothing to install. They still need an invite to get in.
        </p>
      </div>

      {settings.lanEnabled && settings.lanUrl ? (
        <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
          <div className="mx-auto rounded-xl border bg-white p-2 sm:mx-0">
            <QrCode
              value={settings.lanUrl}
              size={148}
              title="This workspace on the local network"
            />
          </div>
          <div className="grid content-start gap-2">
            <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <Badge tone="emerald">Reachable</Badge>
              {settings.addresses.map((entry) => entry.name).join(", ")}
            </span>
            <CopyRow url={settings.lanUrl} />
            <p className={mutedTextClass}>
              Point a phone on the same wifi at this. An invite link built here
              uses this address when the workspace has no public one.
            </p>
            {settings.code ? (
              <p className={`m-0 ${mutedTextClass}`}>
                This workspace is{" "}
                <strong className="font-mono text-foreground">
                  {settings.code}
                </strong>{" "}
                on the network — the same name tomorrow, on another wifi, on
                another port. An invitation carries the code rather than the
                address above, so it keeps working after this machine moves.
              </p>
            ) : null}
            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api.saveSecuritySettings({ lanEnabled: false });
                    window.setTimeout(() => window.location.reload(), 600);
                  } catch (err) {
                    onError(
                      err instanceof Error
                        ? err.message
                        : "Could not close it to the network",
                    );
                    setBusy(false);
                  }
                }}
              >
                Keep it to this machine
              </Button>
            </div>
          </div>
        </div>
      ) : settings.lanEnabled ? (
        <p className="m-0 rounded-lg border px-3 py-2 text-xs text-muted-foreground">
          This machine has no local network address right now.
        </p>
      ) : (
        <form
          className="grid gap-3 rounded-xl border p-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const data = Object.fromEntries(
              new FormData(event.currentTarget).entries(),
            ) as Record<string, string>;
            setBusy(true);
            try {
              const result = await api.saveSecuritySettings({
                lanEnabled: true,
                ...(settings.authConfigured ? {} : { password: data.password }),
              });
              onError(
                result.restartRequired
                  ? "Saved, but this build cannot move the listener — restart the server to finish."
                  : null,
              );
              // The move closes this connection, and everyone signs in from here including this tab.
              window.setTimeout(() => window.location.reload(), 600);
            } catch (err) {
              onError(
                err instanceof Error
                  ? err.message
                  : "Could not open this workspace to the network",
              );
              setBusy(false);
            }
          }}
        >
          <p className="m-0 text-xs text-muted-foreground">
            This workspace is listening on this machine only, which is why its
            address is 127.0.0.1 — a number that means "here" on whatever device
            reads it, so it is no use to anyone else. Opening it to the network
            makes it answer on{" "}
            {settings.addresses[0]?.address || "this machine's network address"}{" "}
            as well.
          </p>
          {settings.authConfigured ? null : (
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Workspace password
              </Label>
              <Input
                name="password"
                type="password"
                required
                minLength={12}
                autoComplete="new-password"
                placeholder="At least 12 characters"
              />
              <span className="text-xs text-muted-foreground">
                Anyone reaching it over the network signs in with this. You will
                be asked for it here too, because once the workspace is on the
                network, being on this machine no longer proves who you are.
              </span>
            </div>
          )}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy}>
              <WifiIcon /> {busy ? "Opening…" : "Open to this network"}
            </Button>
          </div>
        </form>
      )}

      <div className="grid gap-3 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <Label htmlFor="discovery-enabled" className="font-semibold">
              Let others find it
            </Label>
            <p className="mt-1 text-xs text-muted-foreground">
              Says the workspace name and address on the local network every few
              seconds, so nobody has to be told the IP. Never who is in it, and
              never anything secret.
            </p>
          </div>
          <Switch
            id="discovery-enabled"
            checked={settings.enabled}
            disabled={busy || !settings.lanEnabled}
            onCheckedChange={(checked) => save({ enabled: checked })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label className="text-xs text-muted-foreground">
            What it is called
          </Label>
          <div className="flex items-center gap-2">
            <Input
              value={name}
              maxLength={60}
              onChange={(event) => setName(event.target.value)}
              placeholder="Nguyên's workspace"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy || name === settings.name || !name.trim()}
              onClick={() => save({ name })}
            >
              Save
            </Button>
          </div>
        </div>
      </div>

      <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          <RadarIcon className="size-3.5" /> Nearby workspaces ·{" "}
          {settings.peers.length}
        </h3>
        {settings.peers.length ? (
          settings.peers.map((peer) => (
            <PeerRow key={peer.id} peer={peer} onPair={onPair} />
          ))
        ) : (
          <p className="m-0 rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            Nothing else is announcing itself on this network. A workspace
            appears here within a few seconds of someone turning this on.
          </p>
        )}
      </section>
    </Card>
  );
}
