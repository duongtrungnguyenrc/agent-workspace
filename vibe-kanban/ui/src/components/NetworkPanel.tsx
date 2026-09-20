import { useCallback, useEffect, useState } from "react";
import {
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

  /**
   * One switch, because there was never more than one decision here.
   *
   * Answering on the network and saying so on it were two switches, the second disabled until the first was on,
   * and a workspace in between — reachable but silent — was a state nobody wanted and everybody passed through.
   * Turning this on does both; turning it off does both.
   */
  const turnOn = async (password?: string) => {
    setBusy(true);
    try {
      await api.saveSecuritySettings({
        lanEnabled: true,
        ...(settings.authConfigured || !password ? {} : { password }),
      });
      await api.saveDiscovery({ enabled: true }).catch(() => undefined);
      onError(null);
      // Moving the listener closes this connection; the tab comes back on the new address.
      window.setTimeout(() => window.location.reload(), 600);
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : "Could not open this workspace to the network",
      );
      setBusy(false);
    }
  };

  const on = settings.lanEnabled && settings.enabled;

  return (
    <Card className="gap-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold">
            <WifiIcon className="size-4 text-primary" /> Work with others on
            this network
          </h2>
          <p className={`mt-1 ${mutedTextClass}`}>
            Other people running their own Vibe Kanban on the same wifi can find
            this one and be asked onto a ticket. Nobody gets into this
            workspace by it — they work their part on their own machine, with
            their own agent.
          </p>
        </div>
        <Switch
          checked={on}
          disabled={busy}
          onCheckedChange={async (checked) => {
            if (checked) {
              if (!settings.lanEnabled) return; // handled by the form below
              await save({ enabled: true });
              return;
            }
            setBusy(true);
            try {
              await api.saveDiscovery({ enabled: false }).catch(() => undefined);
              await api.saveSecuritySettings({ lanEnabled: false });
              window.setTimeout(() => window.location.reload(), 600);
            } catch (err) {
              onError(
                err instanceof Error ? err.message : "Could not turn it off",
              );
              setBusy(false);
            }
          }}
        />
      </div>

      {settings.lanEnabled ? (
        <div className="grid gap-2 rounded-xl border p-4">
          <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <Badge tone={on ? "emerald" : "neutral"}>
              {on ? "Findable" : "Reachable, but quiet"}
            </Badge>
            {settings.code ? (
              <span className="font-mono text-xs">{settings.code}</span>
            ) : null}
            <span className="text-xs font-normal text-muted-foreground">
              {settings.lanUrl || "no network address right now"}
            </span>
          </span>
          <p className={`m-0 ${mutedTextClass}`}>
            {settings.code ? (
              <>
                Other workspaces know this one as{" "}
                <strong className="font-mono text-foreground">
                  {settings.code}
                </strong>{" "}
                — the same name tomorrow, on another wifi, on another port. An
                invitation carries the code, so it does not go stale the way an
                address does.
              </>
            ) : (
              "This machine has no local network address right now."
            )}
          </p>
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
      ) : (
        <form
          className="grid gap-3 rounded-xl border p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const data = Object.fromEntries(
              new FormData(event.currentTarget).entries(),
            ) as Record<string, string>;
            void turnOn(data.password);
          }}
        >
          <p className="m-0 text-xs text-muted-foreground">
            This workspace answers on 127.0.0.1 — a number that means "here" on
            whatever device reads it, so it is no use to anybody else. Turning
            this on makes it answer on{" "}
            {settings.addresses[0]?.address || "this machine's network address"}{" "}
            as well, and say its name there every few seconds.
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
                autoComplete="new-password"
                placeholder="Whatever you like"
              />
              <span className="text-xs text-muted-foreground">
                Once this workspace is on the network, being at this machine no
                longer proves who you are, so there has to be something to sign
                in with. Any length — it is your wifi.
              </span>
            </div>
          )}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy}>
              <WifiIcon /> {busy ? "Turning it on…" : "Turn it on"}
            </Button>
          </div>
        </form>
      )}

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
