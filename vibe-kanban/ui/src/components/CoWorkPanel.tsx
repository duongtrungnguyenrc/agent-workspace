import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRightIcon,
  BotIcon,
  CheckCircle2Icon,
  EyeIcon,
  SendIcon,
  UnplugIcon,
  UsersIcon,
} from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { mutedTextClass } from "../lib/styles";
import { acquireSocket } from "../lib/socket";
import type { CoworkMessage, CoworkStatus, TicketCowork } from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "./Badge";

const TONE: Record<string, "emerald" | "neutral"> = {
  working: "emerald",
  done: "emerald",
};

const KIND_ICON: Record<string, typeof BotIcon> = {
  agent: BotIcon,
  part: ArrowRightIcon,
  review: EyeIcon,
  status: CheckCircle2Icon,
};

/** One turn, shown as whose it is before anything else — the whole point is telling the two sides apart. */
function Turn({ message, them }: { message: CoworkMessage; them: string }) {
  const mine = message.origin === "ours";
  const Icon = KIND_ICON[message.kind];
  return (
    <li
      className={`grid gap-0.5 rounded-lg border px-3 py-2 ${
        mine ? "" : "border-primary/30 bg-primary/5"
      }`}
    >
      <span className="flex items-center gap-1.5 text-[11px] font-semibold">
        {Icon ? <Icon className="size-3 text-primary" /> : null}
        {mine ? message.author || "You" : `${them} · ${message.author}`}
        <span className="font-normal text-muted-foreground">
          {formatDate(message.createdAt)}
        </span>
      </span>
      <span className="text-xs whitespace-pre-wrap">{message.body}</span>
    </li>
  );
}

/**
 * The shared context of a co-worked ticket.
 *
 * Two people, two workspaces, two agents — each configured however its owner likes, each running on its own
 * machine against its own checkout. What they share is this: what the work is, which part is whose, and every
 * turn either side chooses to put in front of the other. Their agent's turns appear here as they happen, in the
 * same stream as yours, so neither of you is working blind.
 *
 * Nothing in this stream is executed, and nothing in it reaches the other workspace beyond itself. It is what
 * each side knows about the other's work, which is the most two independent machines can honestly share.
 */
export function CoWorkPanel({
  ticketId,
  onError,
}: {
  ticketId: number;
  onError: (message: string | null) => void;
}) {
  const [links, setLinks] = useState<TicketCowork[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const known = useRef(new Set<string>());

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
  known.current = new Set(links.map((link) => link.id));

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
            <>
              <ul className="m-0 grid max-h-72 list-none gap-1.5 overflow-y-auto p-0">
                {(link.messages || []).length ? (
                  (link.messages || []).map((message) => (
                    <Turn
                      key={message.id}
                      message={message}
                      them={link.peerName}
                    />
                  ))
                ) : (
                  <li className="rounded-lg border border-dashed px-3 py-3 text-center text-xs text-muted-foreground">
                    Nothing said yet. Whatever you put here reaches them, and
                    nothing else of this workspace does.
                  </li>
                )}
              </ul>

              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const body = (drafts[link.id] || "").trim();
                  if (!body) return;
                  act(link.id, async () => {
                    await api.coworkSay(link.id, body);
                    setDrafts((current) => ({ ...current, [link.id]: "" }));
                  });
                }}
              >
                <Input
                  value={drafts[link.id] || ""}
                  onChange={(event) =>
                    setDrafts((current) => ({
                      ...current,
                      [link.id]: event.target.value,
                    }))
                  }
                  placeholder={`Say something to ${link.peerName}`}
                />
                <Button type="submit" size="sm" disabled={busy === link.id}>
                  <SendIcon />
                </Button>
              </form>

              {link.online ? null : (
                <p className="m-0 text-[11px] text-muted-foreground">
                  {link.peerName} is not answering just now — a shut laptop, or
                  another network. What you say is kept and goes across when
                  they are back. If they are gone for good, Stop clears the link
                  and they can be asked again from scratch.
                </p>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {link.direction === "sent" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === link.id}
                    onClick={() => {
                      const part = window.prompt(
                        `What part of this is ${link.peerName} taking on?`,
                        link.part,
                      );
                      if (part === null) return;
                      act(link.id, () => api.coworkAssign(link.id, part));
                    }}
                  >
                    <ArrowRightIcon /> Give them a part
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy === link.id}
                  onClick={() => {
                    if (
                      !window.confirm(
                        `Stop co-working this with ${link.peerName}? Your ticket stays; what you said to each other goes.`,
                      )
                    )
                      return;
                    act(link.id, () => api.dropCowork(link.id));
                  }}
                >
                  <UnplugIcon /> Stop
                </Button>
                {(
                  [
                    ["working", "On it"],
                    ["reviewing", "Ready for their review"],
                    ["done", "Done"],
                  ] as [CoworkStatus, string][]
                ).map(([status, label]) => (
                  <Button
                    key={status}
                    size="sm"
                    variant={link.status === status ? "secondary" : "ghost"}
                    disabled={busy === link.id}
                    onClick={() =>
                      act(link.id, () => api.setCoworkStatus(link.id, status))
                    }
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </>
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
