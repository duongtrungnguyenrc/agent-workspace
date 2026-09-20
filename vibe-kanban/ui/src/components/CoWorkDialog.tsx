import { useCallback, useEffect, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  PlayIcon,
  RadarIcon,
  SplitIcon,
  SendIcon,
  UsersIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { mutedTextClass } from "../lib/styles";
import type {
  DiscoveredPeer,
  TicketCowork,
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

const TONE: Record<string, "emerald" | "neutral"> = {
  working: "emerald",
  done: "emerald",
};

/**
 * Asking other workspaces onto one ticket.
 *
 * Nothing here lets anybody into this workspace. What an invitation carries is a secret good for this one
 * ticket's co-work endpoints: whoever takes it up writes their own ticket for the work, on their own machine,
 * and does it with their own agent and their own providers. What crosses afterwards is what the two sides say
 * to each other about the work — and only that.
 *
 * Letting somebody reach this workspace from elsewhere is a remote session. Different feature, different door.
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
  const [nearby, setNearby] = useState<DiscoveredPeer[]>([]);
  const [paired, setPaired] = useState<WorkspacePeer[]>([]);
  const [participants, setParticipants] = useState<TicketCowork[]>([]);
  const [selfCode, setSelfCode] = useState("");
  const [announcing, setAnnouncing] = useState(false);
  const [handout, setHandout] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [division, setDivision] = useState("");
  const [copied, setCopied] = useState(false);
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
  }, [ticketId]);

  useEffect(() => {
    if (!open) return;
    setHandout("");
    load();
  }, [open, load]);

  const pairedUrls = new Set(paired.map((peer) => peer.url));
  /** What has already been said to each workspace, so a row can show where things stand rather than a badge. */
  const standing = new Map(
    participants.flatMap((item) =>
      [item.peerCode, item.peerUrl].filter(Boolean).map((key) => [key, item]),
    ),
  );

  const send = async (peer: DiscoveredPeer) => {
    setBusy(peer.url);
    try {
      await api.inviteToCowork(ticketId, peer.url, part, peer.name, peer.code);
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
            Whoever takes this on writes their own ticket for it, on their own
            machine, and works it with their own agent. Nobody gets into this
            workspace — what crosses is what you say to each other about the
            work.
          </SheetDescription>
        </SheetHeader>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 px-4 pb-6">
          {/* 1 — what each invited workspace is being asked to look at */}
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

          {/* 2 — the other workspaces on this network, each one a button away */}
          <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              <RadarIcon className="size-3.5" /> On this network ·{" "}
              {nearby.length}
            </h3>
            {nearby.length ? (
              nearby.map((peer) => {
                const link = standing.get(peer.code) || standing.get(peer.url);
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
                    {/*
                      A link that is working is not something to send again, and a link that is not working is
                      exactly the thing somebody came here to fix. Showing only "asked" did neither: an
                      invitation that never arrived left the row looking finished, with no way forward.
                    */}
                    {link?.live ? (
                      <div className="flex shrink-0 items-center gap-2">
                        <Badge tone={link.online ? "emerald" : "neutral"}>
                          {link.online ? "working together" : "quiet"}
                        </Badge>
                        {link.online ? null : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy === peer.url}
                            onClick={async () => {
                              setBusy(peer.url);
                              try {
                                await api.dropCowork(link.id);
                                onError(null);
                                await load();
                              } catch (err) {
                                onError(
                                  err instanceof Error
                                    ? err.message
                                    : "Could not let go",
                                );
                              } finally {
                                setBusy(null);
                              }
                            }}
                          >
                            Start over
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="flex shrink-0 items-center gap-2">
                        {link ? (
                          <span className="text-[11px] text-muted-foreground">
                            asked {formatDate(link.updatedAt)}
                          </span>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === peer.url}
                          onClick={() => send(peer)}
                        >
                          <SendIcon />{" "}
                          {busy === peer.url
                            ? "Sending…"
                            : link
                              ? "Ask again"
                              : "Invite"}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <p className="m-0 rounded-lg border border-dashed px-3 py-3 text-center text-xs text-muted-foreground">
                {announcing
                  ? "No other workspace is announcing itself here yet."
                  : "This workspace is not announcing itself. Turn that on in Settings → Access, or hand over a code below."}
              </p>
            )}
          </section>

          {/* 3 — a code for somebody not on this network */}
          <section className="grid gap-2 rounded-xl border p-3">
            <span className="flex items-center gap-1.5 text-xs font-semibold">
              <KeyRoundIcon className="size-3.5 text-muted-foreground" /> Or
              hand over a code
            </span>
            {handout ? (
              <>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={handout}
                    className="font-mono text-xs"
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <Button
                    size="sm"
                    variant={copied ? "outline" : "default"}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(handout);
                        setCopied(true);
                        window.setTimeout(() => setCopied(false), 2000);
                      } catch {
                        /* It is on screen either way. */
                      }
                    }}
                  >
                    {copied ? <CheckIcon /> : <CopyIcon />}
                  </Button>
                </div>
                <p className={`m-0 ${mutedTextClass}`}>
                  Shown once — nothing here keeps it. They paste it into their
                  own Vibe Kanban. {selfCode} names this workspace wherever it
                  moves to, so it does not go stale the way an address does.
                </p>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy === "code"}
                  onClick={async () => {
                    setBusy("code");
                    try {
                      const made = await api.coworkCode(ticketId);
                      setHandout(made.joinCode);
                      onError(null);
                    } catch (err) {
                      onError(
                        err instanceof Error
                          ? err.message
                          : "Could not make a code",
                      );
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  Make a code
                </Button>
                <p className={`m-0 ${mutedTextClass}`}>
                  For somebody who is not on this network. There is no link and
                  no page to open: co-work is not somewhere you go.
                </p>
              </>
            )}
          </section>

          {/* 4 — who is on it, what they have, and setting the agents going */}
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
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {item.part || "no part decided yet"}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {item.live ? (
                    <span
                      aria-hidden
                      className={`inline-block size-2 rounded-full ${
                        item.online ? "bg-emerald-500" : "bg-muted-foreground/40"
                      }`}
                    />
                  ) : null}
                  <Badge tone={TONE[item.status] || "neutral"}>
                    {item.live ? item.status : "not taken up yet"}
                  </Badge>
                </div>
              </div>
            ))}
            <Button
              variant="outline"
              disabled={busy === "divide" || !participants.some((p) => p.live)}
              onClick={async () => {
                setBusy("divide");
                try {
                  // Which half is whose, decided by an agent reading the ticket and what has been said so far.
                  const decided = await api.divideCowork(ticketId);
                  onError(null);
                  await load();
                  setDivision(decided.reason || "Divided.");
                } catch (err) {
                  onError(
                    err instanceof Error ? err.message : "Could not divide it",
                  );
                } finally {
                  setBusy(null);
                }
              }}
            >
              <SplitIcon />
              {busy === "divide" ? "Deciding…" : "Divide the work"}
            </Button>
            {division ? (
              <p className="m-0 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
                {division}
              </p>
            ) : null}
            <Button
              disabled={busy === "start"}
              onClick={async () => {
                setBusy("start");
                try {
                  // Each side then works its own part, with its own agent, on its own machine.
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
              {busy === "start" ? "Starting…" : "Start this side working"}
            </Button>
            <p className={mutedTextClass}>
              An agent reads {ticketTitle} and proposes which half is whose,
              writing it into the shared plan both sides hold — you can change
              or drop a part. Then each side's own agent works its own part.
            </p>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
