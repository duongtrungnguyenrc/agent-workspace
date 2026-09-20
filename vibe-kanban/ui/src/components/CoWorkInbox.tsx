import { useCallback, useEffect, useState } from "react";
import { ExternalLinkIcon, HandshakeIcon, XIcon } from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { acquireSocket } from "../lib/socket";
import type { TicketCowork } from "../types/workspace";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * Invitations from other workspaces to co-work a ticket.
 *
 * Accepting does not take you anywhere. Their workspace is asked what the work is, a ticket for it is written
 * **here** — this workspace's own ticket, its own number, its own agent and branch — and the two are linked so
 * that what each side says about the work reaches the other. Nobody gets into anybody's workspace; that is a
 * remote session, which is a different thing entirely.
 *
 * Where they are is asked of the network at the moment somebody accepts, because the invitation names a
 * workspace rather than an address, and only the name stays true.
 */
export function CoWorkInbox({
  enabled,
  onOpenTicket,
}: {
  enabled: boolean;
  onOpenTicket: (ticketId: number) => void;
}) {
  const [invitations, setInvitations] = useState<TicketCowork[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const all = await api.coworkInvitations();
      setInvitations(all.filter((item) => item.status !== "declined"));
    } catch {
      /* Not being able to ask and having none waiting come to the same thing here. */
    }
  }, [enabled]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!enabled) return;
    const handle = acquireSocket();
    // An invitation can land at any moment: the other workspace does not know or care what this one is doing.
    const onInvited = () => load();
    handle.socket.on("cowork:invited", onInvited);
    return () => {
      handle.socket.off("cowork:invited", onInvited);
      handle.release();
    };
  }, [enabled, load]);

  const accept = async (entry: TicketCowork) => {
    setBusy(entry.id);
    setProblem(null);
    try {
      // Their side is asked what the work is; the ticket that comes back is written here, and is ours.
      const { ticket } = await api.acceptCowork(entry.id);
      setOpen(false);
      await load();
      onOpenTicket(ticket.id);
    } catch (err) {
      setProblem(
        err instanceof Error ? err.message : "Could not reach that workspace",
      );
    } finally {
      setBusy(null);
    }
  };

  if (!enabled || !invitations.length) return null;
  const waiting = invitations.filter((item) => item.status === "invited");

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={
            waiting.length
              ? `${waiting.length} co-work invitation${waiting.length === 1 ? "" : "s"}`
              : "Co-work invitations"
          }
        >
          <HandshakeIcon />
          {waiting.length ? (
            <span className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-primary text-[9px] font-semibold text-primary-foreground tabular-nums">
              {waiting.length > 9 ? "9+" : waiting.length}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 p-0">
        <div className="border-b px-3 py-2">
          <span className="text-xs font-semibold">
            Asked to co-work · {invitations.length}
          </span>
          <p className="m-0 mt-0.5 text-[11px] text-muted-foreground">
            Taking one on writes the ticket in this workspace. You work it with
            your own agent; they see what you say about it, and nothing else.
          </p>
        </div>
        {problem ? (
          <p className="m-0 border-b bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
            {problem}
          </p>
        ) : null}
        <ul className="m-0 max-h-80 list-none overflow-y-auto p-0">
          {invitations.map((entry) => (
            <li className="border-b px-3 py-2 last:border-b-0" key={entry.id}>
              <span className="block text-xs font-semibold">
                {entry.peerName} asked you onto{" "}
                {entry.title || `#${entry.remoteTicketId ?? ""}`}
              </span>
              {entry.part ? (
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  to look at {entry.part}
                </span>
              ) : null}
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                {entry.peerCode || entry.peerName} · {formatDate(entry.createdAt)}
              </span>
              {entry.ticketId ? (
                <div className="mt-1.5 flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setOpen(false);
                      onOpenTicket(entry.ticketId as number);
                    }}
                  >
                    <ExternalLinkIcon /> Open it here
                  </Button>
                </div>
              ) : (
              <div className="mt-1.5 flex items-center gap-1.5">
                <Button
                  size="sm"
                  disabled={busy === entry.id}
                  onClick={() => accept(entry)}
                >
                  <HandshakeIcon />
                  {busy === entry.id ? "Copying it here…" : "Take it on"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    await api
                      .setCoworkStatus(entry.id, "declined")
                      .catch(() => undefined);
                    setInvitations((current) =>
                      current.filter((item) => item.id !== entry.id),
                    );
                  }}
                >
                  <XIcon /> No
                </Button>
              </div>
              )}
            </li>
          ))}
        </ul>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
