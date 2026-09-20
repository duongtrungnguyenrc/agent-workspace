import { useCallback, useEffect, useState } from "react";
import { MessagesSquareIcon, UsersIcon } from "lucide-react";
import { api } from "../lib/api";
import { openCoworkDrawer } from "../lib/agent-drawer";
import { mutedTextClass } from "../lib/styles";
import { acquireSocket } from "../lib/socket";
import type { TicketCowork } from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Badge } from "./Badge";

const TONE: Record<string, "emerald" | "neutral"> = {
  working: "emerald",
  done: "emerald",
};

/**
 * Who is co-working this ticket, on the ticket.
 *
 * Deliberately only the standing of each link — who, which part, where they have got to, whether they are
 * answering — and a way through to the window where the work happens. The conversation between the two
 * workspaces used to be inlined here, which put a chat in the middle of a page people come to for a
 * specification, and put it a long way from the agent it is about.
 */
export function CoWorkPanel({
  ticketId,
  onError,
}: {
  ticketId: number;
  onError: (message: string | null) => void;
}) {
  const [links, setLinks] = useState<TicketCowork[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLinks(await api.ticketCowork(ticketId));
    } catch {
      /* A ticket nobody is co-working simply has none. */
    }
  }, [ticketId]);

  useEffect(() => {
    load();
  }, [load]);

  // Their turns arrive when they arrive: the other workspace does not know what this one is doing.
  useEffect(() => {
    const handle = acquireSocket();
    const onMessage = (payload: { ticketId: number | null }) => {
      if (payload?.ticketId === ticketId) load();
    };
    const onChanged = (entry: { ticketId: number | null }) => {
      if (entry?.ticketId === ticketId) load();
    };
    handle.socket.on("cowork:message", onMessage);
    handle.socket.on("cowork:changed", onChanged);
    return () => {
      handle.socket.off("cowork:message", onMessage);
      handle.socket.off("cowork:changed", onChanged);
      handle.release();
    };
  }, [ticketId, load]);

  const act = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await run();
      onError(null);
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not reach them");
    } finally {
      setBusy(null);
    }
  };

  if (!links.length) return null;

  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-xl border p-4">
      <div>
        <h3 className="m-0 flex items-center gap-2 text-sm font-semibold">
          <UsersIcon className="size-4 text-primary" /> Co-working this ·{" "}
          {links.length}
        </h3>
        <p className={`mt-1 ${mutedTextClass}`}>
          Each side works this on its own machine with its own agent. What you
          say here is what they see — and it is all they see of this workspace.
        </p>
      </div>

      {links.map((link) => (
        <article className="grid gap-2 rounded-lg border p-3" key={link.id}>
          <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="min-w-0">
              <strong className="block truncate text-sm font-semibold">
                {link.peerName}
                <span className="ml-1.5 font-mono text-[11px] font-normal text-muted-foreground">
                  {link.peerCode}
                </span>
              </strong>
              <span className="block truncate text-[11px] text-muted-foreground">
                {link.direction === "sent"
                  ? "you asked them"
                  : "they asked you"}
                {link.part ? ` · ${link.part}` : " · no part decided yet"}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {link.live ? (
                <span
                  aria-hidden
                  title={link.online ? "answering" : "not answering just now"}
                  className={`inline-block size-2 rounded-full ${
                    link.online ? "bg-emerald-500" : "bg-muted-foreground/40"
                  }`}
                />
              ) : null}
              <Badge tone={TONE[link.status] || "neutral"}>{link.status}</Badge>
              {link.live ? null : (
                <Badge tone="neutral">not taken up yet</Badge>
              )}
            </div>
          </header>

          {link.live ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" asChild>
                <a
                  href={`/cowork?ticket=${ticketId}`}
                  onClick={(event) => openCoworkDrawer(event, ticketId)}
                >
                  <MessagesSquareIcon /> Open co-work
                </a>
              </Button>
              {link.online ? null : (
                <span className="text-[11px] text-muted-foreground">
                  not answering just now
                </span>
              )}
            </div>
          ) : (
            <p className={`m-0 ${mutedTextClass}`}>
              {link.direction === "sent"
                ? `Waiting for ${link.peerName} to take it on. Nothing crosses until they do.`
                : "Take it on from the invitations in the app bar, and this becomes a conversation."}
            </p>
          )}
        </article>
      ))}
    </section>
  );
}
