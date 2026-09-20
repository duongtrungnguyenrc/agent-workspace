import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftIcon,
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
import type {
  CoworkMessage,
  CoworkStatus,
  TicketCowork,
} from "../types/workspace";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "./Badge";
import { AgentConsole } from "./AgentConsole";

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

function Turn({ message, them }: { message: CoworkMessage; them: string }) {
  const mine = message.origin === "ours";
  const Icon = KIND_ICON[message.kind];
  return (
    <li
      className={`grid gap-0.5 rounded-lg border px-3 py-2 ${
        mine ? "" : "border-sky-500/30 bg-sky-500/5"
      }`}
    >
      <span className="flex items-center gap-1.5 text-[11px] font-semibold">
        {Icon ? <Icon className="size-3 text-primary" /> : null}
        {mine ? message.author || "You" : `${them} · ${message.author}`}
        <span className="font-normal text-muted-foreground">
          {formatDate(message.createdAt)}
        </span>
      </span>
      <span className="text-xs leading-5 whitespace-pre-wrap">
        {message.body}
      </span>
    </li>
  );
}

/**
 * The window for working one ticket with another workspace.
 *
 * Deliberately its own window, and deliberately two columns. The conversation with the other side and the agent
 * doing the work are different things at different tempos — one is people and their agents agreeing what is
 * whose, the other is a run happening — and interleaving them made each harder to read. Side by side, you can
 * watch your agent while answering theirs.
 *
 * The agent here is the ordinary Vibe Kanban agent, whole and unchanged: same runtimes, same providers, same
 * approvals. It knows about the co-work because the server tells every run on this ticket who else is on it,
 * not because this window does anything special to it.
 */
export function CoWorkWindow({
  ticketId,
  onBack,
  onError,
  selfId,
  isOwner = true,
}: {
  ticketId: number;
  onBack: () => void;
  onError: (message: string) => void;
  selfId?: string | null;
  isOwner?: boolean;
}) {
  const [links, setLinks] = useState<TicketCowork[]>([]);
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const foot = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const [joined, ticket] = await Promise.all([
        api.ticketCowork(ticketId),
        api.ticket(ticketId).catch(() => null),
      ]);
      setLinks(joined);
      if (ticket) setTitle(ticket.title);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not read this");
    }
  }, [ticketId, onError]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const handle = acquireSocket();
    const onChange = (payload: { ticketId?: number | null }) => {
      if (!payload?.ticketId || payload.ticketId === ticketId) load();
    };
    handle.socket.on("cowork:message", onChange);
    handle.socket.on("cowork:changed", onChange);
    return () => {
      handle.socket.off("cowork:message", onChange);
      handle.socket.off("cowork:changed", onChange);
      handle.release();
    };
  }, [ticketId, load]);

  // New turns land at the bottom, which is where somebody reading a conversation is looking.
  const said = links.flatMap((link) =>
    (link.messages || []).map((message) => ({ message, them: link.peerName })),
  );
  said.sort((a, b) =>
    a.message.createdAt === b.message.createdAt
      ? 0
      : a.message.createdAt < b.message.createdAt
        ? -1
        : 1,
  );
  useEffect(() => {
    foot.current?.scrollIntoView({ block: "end" });
  }, [said.length]);

  const act = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await run();
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not reach them");
    } finally {
      setBusy(null);
    }
  };

  const live = links.filter((link) => link.live);

  return (
    <div className="grid h-[calc(100vh-var(--app-bar-height))] grid-cols-[minmax(0,1fr)] gap-4 p-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col gap-3">
        <div className="flex items-center gap-2">
          <Button size="icon-sm" variant="ghost" onClick={onBack}>
            <ArrowLeftIcon />
          </Button>
          <div className="min-w-0">
            <h1 className="m-0 truncate text-sm font-semibold">
              Co-working VK-{ticketId}
            </h1>
            <p className="m-0 truncate text-xs text-muted-foreground">
              {title}
            </p>
          </div>
        </div>

        {links.map((link) => (
          <Card className="gap-2 p-3" key={link.id}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <div className="min-w-0">
                <strong className="flex items-center gap-1.5 text-sm font-semibold">
                  {link.live ? (
                    <span
                      aria-hidden
                      title={link.online ? "answering" : "not answering"}
                      className={`inline-block size-2 shrink-0 rounded-full ${
                        link.online
                          ? "bg-emerald-500"
                          : "bg-muted-foreground/40"
                      }`}
                    />
                  ) : null}
                  <span className="truncate">{link.peerName}</span>
                  <span className="font-mono text-[11px] font-normal text-muted-foreground">
                    {link.peerCode}
                  </span>
                </strong>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {link.part || "no part decided yet"}
                </span>
              </div>
              <Badge tone={TONE[link.status] || "neutral"}>
                {link.live ? link.status : "not taken up yet"}
              </Badge>
            </div>
            {link.live ? (
              <div className="flex flex-wrap items-center gap-1">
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
                {(
                  [
                    ["working", "On it"],
                    ["reviewing", "Ready for review"],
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
              </div>
            ) : (
              <p className={`m-0 ${mutedTextClass}`}>
                {link.direction === "sent"
                  ? `Waiting for ${link.peerName} to take it on.`
                  : "Take it on from the invitations in the app bar."}
              </p>
            )}
          </Card>
        ))}

        <Card className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden p-0">
          <div className="border-b px-3 py-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold">
              <UsersIcon className="size-3.5 text-primary" /> Between the
              workspaces
            </span>
            <p className="m-0 mt-0.5 text-[11px] text-muted-foreground">
              What you put here is what they see, and it is all they see of this
              workspace.
            </p>
          </div>
          <ul className="m-0 flex-1 list-none space-y-1.5 overflow-y-auto p-3">
            {said.length ? (
              said.map(({ message, them }) => (
                <Turn key={message.id} message={message} them={them} />
              ))
            ) : (
              <li className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                Nothing said yet. Their agent's turns arrive here too.
              </li>
            )}
            <div ref={foot} />
          </ul>
          <form
            className="flex items-center gap-2 border-t p-2"
            onSubmit={(event) => {
              event.preventDefault();
              const body = draft.trim();
              if (!body || !live.length) return;
              act("say", async () => {
                await Promise.all(
                  live.map((link) => api.coworkSay(link.id, body)),
                );
                setDraft("");
              });
            }}
          >
            <Input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              disabled={!live.length}
              className="h-8 text-xs"
              placeholder={
                live.length
                  ? `Say something to ${live.map((link) => link.peerName).join(" and ")}`
                  : "Nobody has taken this on yet"
              }
            />
            <Button
              type="submit"
              size="icon-sm"
              disabled={busy === "say" || !live.length}
            >
              <SendIcon />
            </Button>
          </form>
        </Card>
      </div>

      {/* The ordinary agent, whole. It reads the co-work context because the server puts it on every run. */}
      <Card className="flex min-h-0 flex-col gap-0 overflow-hidden p-3">
        <AgentConsole onError={onError} selfId={selfId} isOwner={isOwner} />
      </Card>
    </div>
  );
}
