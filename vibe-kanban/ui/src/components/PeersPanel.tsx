import { useCallback, useEffect, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  LinkIcon,
  PlugZapIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { mutedTextClass } from "../lib/styles";
import { acquireSocket } from "../lib/socket";
import type {
  PeerInvite,
  PeerSettings,
  WorkspacePeer,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "./Badge";

/** The code is shown once, because it is a secret and it is spent the moment it is used. */
function FreshCode({
  invite,
  self,
}: {
  invite: PeerInvite & { token: string };
  self: string;
}) {
  const [copied, setCopied] = useState(false);
  const code = `${self}#${invite.token}`;
  return (
    <Card className="gap-2 border-primary/40 bg-primary/5 px-4 py-3">
      <strong className="flex items-center gap-2 text-sm font-semibold">
        <LinkIcon className="size-4 shrink-0 text-primary" /> Pairing code
      </strong>
      <p className={mutedTextClass}>
        Send this to the other person. They paste it into their own Vibe Kanban
        under Peers. It works once, and it expires in an hour.
      </p>
      <div className="flex items-center gap-2">
        <Input
          readOnly
          value={code}
          className="font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          size="sm"
          variant={copied ? "outline" : "default"}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            } catch {
              /* The code is on screen either way. */
            }
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </Card>
  );
}

function PeerRow({
  peer,
  onDrop,
}: {
  peer: WorkspacePeer;
  onDrop: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-3 py-2">
      <div className="min-w-0">
        <strong className="flex items-center gap-2 text-sm font-semibold">
          <span
            aria-hidden
            className={`inline-block size-2 shrink-0 rounded-full ${
              peer.online ? "bg-emerald-500" : "bg-muted-foreground/40"
            }`}
          />
          <span className="truncate">{peer.name}</span>
        </strong>
        <span className="block truncate font-mono text-[11px] text-muted-foreground">
          {peer.url}
        </span>
        <span className="block text-[11px] text-muted-foreground">
          {peer.online
            ? `answered ${formatDate(peer.lastPongAt || peer.createdAt)}`
            : peer.lastPongAt
              ? `last answered ${formatDate(peer.lastPongAt)}`
              : "has not answered yet"}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Badge tone={peer.online ? "emerald" : "neutral"}>
          {peer.online ? "connected" : "quiet"}
        </Badge>
        <Button size="sm" variant="ghost" onClick={onDrop}>
          <UnplugIcon /> Unpair
        </Button>
      </div>
    </div>
  );
}

/**
 * The other workspaces this one is paired with.
 *
 * Both sides stay whole: each keeps its own tickets, its own providers and its own agents, and can do everything it
 * could alone. A pairing is a line between two independent machines — either end can hang up, and nothing about the
 * other's workspace is inherited by doing so.
 */
export function PeersPanel({
  onError,
  pairWith,
}: {
  onError: (message: string | null) => void;
  /** An address chosen from the nearby list, so only the code is left to paste. */
  pairWith?: string | null;
}) {
  const [settings, setSettings] = useState<PeerSettings | null>(null);
  const [fresh, setFresh] = useState<(PeerInvite & { token: string }) | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [address, setAddress] = useState("");

  // Choosing a nearby workspace fills the address in, and the form asks only for the code it cannot know.
  useEffect(() => {
    if (pairWith) setAddress(pairWith);
  }, [pairWith]);

  const load = useCallback(async () => {
    try {
      setSettings(await api.peers());
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to read peers");
    }
  }, [onError]);

  useEffect(() => {
    load();
  }, [load]);

  // A peer going quiet or answering again is news the server already has.
  useEffect(() => {
    const handle = acquireSocket();
    const onChanged = (payload: { peers: WorkspacePeer[] }) =>
      setSettings((current) =>
        current ? { ...current, peers: payload?.peers || [] } : current,
      );
    handle.socket.on("peers:changed", onChanged);
    return () => {
      handle.socket.off("peers:changed", onChanged);
      handle.release();
    };
  }, []);

  if (!settings) return null;
  const reachable = settings.self?.url || null;

  return (
    <Card className="gap-5 p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <PlugZapIcon className="size-4 text-primary" /> Paired workspaces
        </h2>
        <p className={`mt-1 ${mutedTextClass}`}>
          Another person running their own Vibe Kanban, on their own machine.
          Both stay whole — their tickets, their providers, their agents — and
          the link is only ever each side asking the other whether it is still
          there. Either end can hang up without asking.
        </p>
      </div>

      {!reachable ? (
        <p className="m-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          This workspace has no address anyone else can reach yet. Open it to
          the network above, and pairing becomes possible in both directions.
        </p>
      ) : null}

      <div className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2">
        <div className="grid content-start gap-1.5">
          <Label className="text-xs text-muted-foreground">
            Invite a workspace
          </Label>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !reachable}
            onClick={async () => {
              setBusy(true);
              try {
                setFresh(await api.createPeerInvite());
                onError(null);
                await load();
              } catch (err) {
                onError(
                  err instanceof Error ? err.message : "Could not make a code",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            Make a pairing code
          </Button>
        </div>
        <form
          className="grid content-start gap-1.5"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const code = String(new FormData(form).get("code") || "").trim();
            // A code carries its own address, so either field alone is enough.
            const cut = code.lastIndexOf("#");
            const url = cut > 0 ? code.slice(0, cut) : address.trim();
            const token = cut > 0 ? code.slice(cut + 1) : code;
            if (!url || !token) {
              onError("Paste the whole code, or pick a workspace to pair with");
              return;
            }
            setBusy(true);
            try {
              await api.pairWithPeer(url, token);
              form.reset();
              setAddress("");
              onError(null);
              await load();
            } catch (err) {
              onError(err instanceof Error ? err.message : "Could not pair");
            } finally {
              setBusy(false);
            }
          }}
        >
          <Label className="text-xs text-muted-foreground">
            Or pair with a code you were sent
          </Label>
          {address ? (
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              pairing with {address}
            </span>
          ) : null}
          <div className="flex items-center gap-2">
            <Input
              name="code"
              placeholder={
                address
                  ? "the code they gave you"
                  : "http://192.168.1.42:8765#…"
              }
              className="font-mono text-xs"
            />
            <Button type="submit" size="sm" disabled={busy || !reachable}>
              Pair
            </Button>
          </div>
        </form>
      </div>

      {fresh && reachable ? (
        <FreshCode invite={fresh} self={reachable} />
      ) : null}

      <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Paired · {settings.peers.length}
        </h3>
        {settings.peers.length ? (
          settings.peers.map((peer) => (
            <PeerRow
              key={peer.id}
              peer={peer}
              onDrop={async () => {
                if (!window.confirm(`Unpair from ${peer.name}?`)) return;
                try {
                  await api.revokePeer(peer.id);
                  await load();
                } catch (err) {
                  onError(
                    err instanceof Error ? err.message : "Could not unpair",
                  );
                }
              }}
            />
          ))
        ) : (
          <p className="m-0 rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            No other workspace is paired with this one yet.
          </p>
        )}
      </section>

      {settings.invites.filter((invite) => invite.active).length ? (
        <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Codes not yet used
          </h3>
          {settings.invites
            .filter((invite) => invite.active)
            .map((invite) => (
              <div
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-3 py-2"
                key={invite.id}
              >
                <span className="min-w-0 text-xs text-muted-foreground">
                  made {formatDate(invite.createdAt)}
                  {invite.expiresAt
                    ? ` · expires ${formatDate(invite.expiresAt)}`
                    : ""}
                </span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Revoke this code"
                  onClick={async () => {
                    await api
                      .revokePeerInvite(invite.id)
                      .catch(() => undefined);
                    await load();
                  }}
                >
                  <Trash2Icon />
                </Button>
              </div>
            ))}
        </section>
      ) : null}
    </Card>
  );
}
