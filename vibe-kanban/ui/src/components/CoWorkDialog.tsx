import { useCallback, useEffect, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  LinkIcon,
  PlayIcon,
  RadarIcon,
  SendIcon,
  UsersIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { mutedTextClass } from "../lib/styles";
import type {
  DiscoveredPeer,
  TicketCowork,
  WorkspaceInvite,
  WorkspacePeer,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Badge } from "./Badge";
import { QrCode } from "./QrCode";

/** Copies a short secret and says so for a moment, because there is nothing else to show for the act. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant={copied ? "outline" : "default"}
      disabled={!value}
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2000);
        } catch {
          /* It is on screen either way. */
        }
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

/**
 * Bringing other workspaces onto one ticket.
 *
 * Everything here is about this ticket: what travels opens it and the work beneath it, and nothing else of this
 * workspace. Whoever takes it up does so on their own machine with their own agent — this side only says what the
 * work is, and then sets the agents going.
 *
 * What travels is a code rather than an address. An address is where this machine happens to be answering this
 * afternoon; a code is who it is, and the network is asked where that is at the moment somebody acts on it. So an
 * invitation still works after a laptop moves desks, changes network or comes back on a different port.
 */
export function CoWorkDialog({
  ticketId,
  ticketCode,
  ticketTitle,
  open,
  onOpenChange,
  onError,
}: {
  ticketId: number;
  ticketCode: string;
  ticketTitle: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onError: (message: string | null) => void;
}) {
  const [invite, setInvite] = useState<
    (WorkspaceInvite & { token: string }) | null
  >(null);
  const [nearby, setNearby] = useState<DiscoveredPeer[]>([]);
  const [paired, setPaired] = useState<WorkspacePeer[]>([]);
  const [participants, setParticipants] = useState<TicketCowork[]>([]);
  const [selfUrl, setSelfUrl] = useState<string | null>(null);
  const [selfCode, setSelfCode] = useState("");
  const [announcing, setAnnouncing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [part, setPart] = useState("");

  const load = useCallback(async () => {
    const [network, peers, joined] = await Promise.all([
      api.discovery().catch(() => null),
      api.peers().catch(() => null),
      api.ticketCowork(ticketId).catch(() => []),
    ]);
    setNearby(network?.peers || []);
    setPaired(peers?.peers || []);
    setParticipants(joined || []);
    setSelfCode(network?.code || "");
    setAnnouncing(Boolean(network?.enabled));
    setSelfUrl(peers?.self?.url || network?.lanUrl || window.location.origin);
  }, [ticketId]);

  useEffect(() => {
    if (!open) return;
    setInvite(null);
    load();
    // An invitation is minted as soon as the dialog opens: it is the thing most people came here for.
    api
      .createInvite({
        role: "editor",
        scope: "ticket",
        ticket_id: ticketId,
        label: ticketCode,
        expires: "7d",
      })
      .then((value) => setInvite(value as WorkspaceInvite & { token: string }))
      .catch((err) =>
        onError(err instanceof Error ? err.message : "Could not make a code"),
      );
  }, [open, ticketId, ticketCode, load, onError]);

  const base = selfUrl || window.location.origin;
  const url = invite ? `${base}/join?t=${encodeURIComponent(invite.token)}` : "";
  const joinCode = invite && selfCode ? `${selfCode}#${invite.token}` : "";
  const pairedUrls = new Set(paired.map((peer) => peer.url));
  const invited = new Set(participants.map((item) => item.peerUrl));

  const send = async (peer: DiscoveredPeer) => {
    setBusy(peer.url);
    try {
      // Pairing is not a precondition. An unpaired workspace is knocked on directly, and what lands there is the
      // code — so the person on the other end has something to act on without anyone pasting an address.
      await api.inviteToCowork(ticketId, peer.url, part, peer.name);
      onError(null);
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not send the invite");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto sm:max-w-lg"
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <UsersIcon className="size-4 text-primary" /> Co-work on {ticketCode}
          </SheetTitle>
          <SheetDescription>
            Everything here opens {ticketCode} and the work under it — never the
            rest of this workspace. Whoever joins works it on their own machine,
            with their own agent.
          </SheetDescription>
        </SheetHeader>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 px-4 pb-6">
          {/* 1 — the code, which is the thing to hand somebody */}
          <section className="grid gap-3 rounded-xl border p-3">
            <span className="text-xs font-semibold">
              Anyone with this code
            </span>
            <div className="grid gap-1.5">
              <Input
                readOnly
                value={joinCode || url}
                className="font-mono text-xs"
                onFocus={(event) => event.currentTarget.select()}
              />
              <div className="flex items-center gap-2">
                <p className={`m-0 flex-1 ${mutedTextClass}`}>
                  {joinCode
                    ? `${selfCode} is this workspace, wherever it moves to. They paste the whole line into their own Vibe Kanban and land on ${ticketCode}.`
                    : `Send this link. They name themselves and land on ${ticketCode}.`}
                </p>
                <CopyButton
                  value={joinCode || url}
                  label="Copy the co-work code"
                />
              </div>
            </div>

            {joinCode && !announcing ? (
              <p className="m-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-400">
                Nobody can look {selfCode} up while this workspace is not
                announcing itself on the network. Turn that on in Settings →
                Access, or send the link below instead.
              </p>
            ) : null}

            <div className="flex flex-col items-center gap-3 border-t pt-3 sm:flex-row sm:items-start">
              <div className="shrink-0 rounded-xl border bg-white p-2">
                {url ? (
                  <QrCode
                    value={url}
                    size={112}
                    title={`Co-work on ${ticketCode}`}
                  />
                ) : null}
              </div>
              <div className="grid min-w-0 flex-1 gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  <LinkIcon className="size-3.5 text-muted-foreground" /> Or a
                  phone, or a browser
                </span>
                <p className={`m-0 ${mutedTextClass}`}>
                  A camera has no way to look a code up, so this is the address
                  itself — good now, and only while this machine stays where it
                  is.
                </p>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={url}
                    className="font-mono text-[11px]"
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <CopyButton value={url} label="Copy the link" />
                </div>
              </div>
            </div>
          </section>

          {/* 2 — what each invited workspace is being asked to look at */}
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">
              What to ask them to look at (optional)
            </Label>
            <Input
              value={part}
              onChange={(event) => setPart(event.target.value)}
              placeholder="the retry path, or the empty states"
            />
          </div>

          {/* 3 — the other workspaces on this network, each one a button away */}
          <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              <RadarIcon className="size-3.5" /> On this network ·{" "}
              {nearby.length}
            </h3>
            {nearby.length ? (
              nearby.map((peer) => {
                const already = invited.has(peer.url);
                return (
                  <div
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-3 py-2"
                    key={peer.id}
                  >
                    <div className="min-w-0">
                      <strong className="block truncate text-sm font-semibold">
                        {peer.name}
                      </strong>
                      <span className="block truncate font-mono text-[11px] text-muted-foreground">
                        {peer.code || peer.url}
                        {pairedUrls.has(peer.url) ? " · paired" : ""}
                      </span>
                    </div>
                    {already ? (
                      <Badge tone="emerald">invited</Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === peer.url}
                        onClick={() => send(peer)}
                      >
                        <SendIcon />{" "}
                        {busy === peer.url ? "Sending…" : "Invite"}
                      </Button>
                    )}
                  </div>
                );
              })
            ) : (
              <p className="m-0 rounded-lg border border-dashed px-3 py-3 text-center text-xs text-muted-foreground">
                No other workspace is announcing itself here. The code above
                works for anyone regardless.
              </p>
            )}
          </section>

          {/* 4 — who is on it, and setting the agents going */}
          <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <h3 className="m-0 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              On {ticketCode} · {participants.length}
            </h3>
            {participants.map((item) => (
              <div
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-3 py-2"
                key={item.id}
              >
                <div className="min-w-0">
                  <strong className="block truncate text-sm font-semibold">
                    {item.peerName}
                  </strong>
                  {item.part ? (
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {item.part}
                    </span>
                  ) : null}
                </div>
                <Badge tone={item.status === "working" ? "emerald" : "neutral"}>
                  {item.status}
                </Badge>
              </div>
            ))}
            <Button
              disabled={busy === "start"}
              onClick={async () => {
                setBusy("start");
                try {
                  // The elector decides the shape, the orchestrator plans, and the agents go.
                  await api.dispatchTicket(ticketId, {});
                  onError(null);
                  onOpenChange(false);
                } catch (err) {
                  onError(
                    err instanceof Error ? err.message : "Could not start",
                  );
                } finally {
                  setBusy(null);
                }
              }}
            >
              <PlayIcon />
              {busy === "start" ? "Starting…" : "Start working it"}
            </Button>
            <p className={mutedTextClass}>
              An agent decides how {ticketTitle} should be split, plans it, and
              the work begins. You approve the plan, as always.
            </p>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
