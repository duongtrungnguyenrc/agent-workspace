import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRightIcon,
  BotIcon,
  CheckCircle2Icon,
  EyeIcon,
  PanelRightCloseIcon,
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
import type { TranscriptItem } from "./agent-console-model";
import { AgentConsole } from "./AgentConsole";
import { CoWorkPlan } from "./CoWorkPlan";
import { SidePanel, readPanelWidth as read } from "./SidePanel";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

const STORAGE_KEY = "vibe-kanban:cowork-panel-width";
const MERGE_KEY = "vibe-kanban:cowork-merge-turns";
/** Wide enough that the conversation and the agent can sit side by side instead of taking turns. */
const SPLIT_AT = 700;

export function readCoworkPanelWidth() {
  return read(STORAGE_KEY, 520);
}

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
 * Co-work, docked beside the workspace the way the agent is.
 *
 * Its own panel rather than a page, because working a ticket with somebody is something you do *while* looking at
 * the board and the ticket, not instead of them — and because it is the same kind of thing as the agent panel, so
 * it should be reached the same way and sit in the same place.
 *
 * Inside it are the two halves of co-work: what the two workspaces are saying to each other, and this side's own
 * agent doing its part. Narrow, they take turns; dragged wide, they sit side by side. The agent here is the
 * ordinary one — same runtimes, same providers, same approvals — and it knows about the co-work because the
 * server puts that on every run against this ticket, not because this panel does anything to it.
 */
export function CoWorkPanelDrawer({
  open,
  ticketId,
  width,
  onWidth,
  onClose,
  onError,
  selfId,
  isOwner = true,
}: {
  open: boolean;
  ticketId: number;
  width: number;
  onWidth: (width: number) => void;
  onClose: () => void;
  onError: (message: string) => void;
  selfId?: string | null;
  isOwner?: boolean;
}) {
  const [links, setLinks] = useState<TicketCowork[]>([]);
  const [selfCode, setSelfCode] = useState("");
  const [selfState, setSelfState] = useState<{
    status?: string;
    progress?: number;
  }>({});
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [showing, setShowing] = useState<"talk" | "agent">("talk");
  /**
   * Whether the other side's turns appear in the agent's transcript as well as in the conversation.
   *
   * On by default, because the reason to have this panel open is that somebody else is working the same ticket
   * and you would rather not miss what they found. Off is for when the noise outweighs that — a long run of your
   * own, or the two columns open side by side where it would only be saying the same thing twice.
   */
  const [merge, setMerge] = useState(() => {
    try {
      return window.localStorage.getItem(MERGE_KEY) !== "false";
    } catch {
      return true;
    }
  });
  const foot = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (!ticketId) return;
    try {
      const [joined, ticket] = await Promise.all([
        api.ticketCowork(ticketId),
        // The same two facts the other side is publishing about itself, so both bars mean one thing.
        api.ticket(ticketId).catch(() => null),
      ]);
      setLinks(joined);
      if (ticket)
        setSelfState({
          status: ticket.status,
          progress: Number(ticket.progress_percent) || 0,
        });
    } catch {
      /* The panel only opens on a ticket that has some. */
    }
  }, [ticketId]);

  // This workspace's own code, which is what "mine" means in a list both sides hold.
  useEffect(() => {
    if (!open || selfCode) return;
    api
      .discovery()
      .then((network) => setSelfCode(network.code || ""))
      .catch(() => undefined);
  }, [open, selfCode]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  useEffect(() => {
    if (!open || !ticketId) return;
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
  }, [open, ticketId, load]);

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
  }, [said.length, showing]);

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
  const split = width >= SPLIT_AT;

  const conversation = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
      <div className="border-b px-3 py-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold">
          <UsersIcon className="size-3.5 text-primary" /> Between the workspaces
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
            await Promise.all(live.map((link) => api.coworkSay(link.id, body)));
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
    </div>
  );

  const theirTurns: TranscriptItem[] = said.map(({ message, them }) => ({
    kind: "cowork",
    id: `cowork-${message.id}`,
    at: message.createdAt,
    runId: null,
    workspace: them,
    author: message.origin === "ours" ? "" : message.author,
    body: message.body,
    messageKind: message.kind,
    mine: message.origin === "ours",
  }));

  const agent = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
      <label className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <UsersIcon className="size-3 text-sky-600 dark:text-sky-400" />
          {/* Phrased so it reads the same for one workspace or four, and for any name. */}
          Show turns from{" "}
          {links.map((link) => link.peerName).join(" and ") || "the others"} here
        </span>
        <Switch
          checked={merge}
          onCheckedChange={(next) => {
            setMerge(next);
            try {
              window.localStorage.setItem(MERGE_KEY, String(next));
            } catch {
              /* a private window keeps the default */
            }
          }}
        />
      </label>
      <div className="flex min-h-0 flex-1 flex-col p-2">
        {/*
          The ticket is handed over rather than left to the address bar. Co-work is always about one ticket, and
          it is the whole context the agent needs — nobody should have to name it again in the first message.
          Keyed on it so reopening the panel on another ticket starts on that one.
        */}
        <AgentConsole
          key={ticketId}
          ticket={ticketId}
          onError={onError}
          selfId={selfId}
          isOwner={isOwner}
          extraItems={merge ? theirTurns : undefined}
        />
      </div>
    </div>
  );

  return (
    <SidePanel
      open={open}
      label="Co-work"
      width={width}
      onWidth={onWidth}
      storageKey={STORAGE_KEY}
    >
      <header className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <UsersIcon className="size-4 shrink-0 text-primary" />
          <div className="min-w-0">
            <strong className="block truncate text-sm font-semibold">
              Co-working VK-{ticketId}
            </strong>
            <span className="block truncate text-[11px] text-muted-foreground">
              {links.length
                ? links.map((link) => link.peerName).join(", ")
                : "nobody yet"}
            </span>
          </div>
        </div>
        <Button
          size="icon"
          variant="ghost"
          className="size-7 shrink-0 text-muted-foreground"
          aria-label="Close the co-work panel"
          onClick={onClose}
        >
          <PanelRightCloseIcon className="size-4" />
        </Button>
      </header>

      <div className="mb-2 grid gap-1.5">
        {links.map((link) => (
          <div className="rounded-lg border px-2.5 py-2" key={link.id}>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <strong className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
                {link.live ? (
                  <span
                    aria-hidden
                    title={link.online ? "answering" : "not answering"}
                    className={`inline-block size-2 shrink-0 rounded-full ${
                      link.online ? "bg-emerald-500" : "bg-muted-foreground/40"
                    }`}
                  />
                ) : null}
                <span className="truncate">{link.peerName}</span>
                <span className="font-mono text-[10px] font-normal text-muted-foreground">
                  {link.peerCode}
                </span>
              </strong>
              <Badge tone={TONE[link.status] || "neutral"}>
                {link.live ? link.status : "not taken up yet"}
              </Badge>
            </div>
            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
              {link.part || "no part decided yet"}
            </span>
            {link.live ? (
              <div className="mt-1.5 grid gap-1.5">
                <CoWorkPlan
                  link={link}
                  selfCode={selfCode}
                  selfState={selfState}
                  onError={onError}
                  onChanged={load}
                />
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
                    <ArrowRightIcon /> Part
                  </Button>
                ) : null}
                {(
                  [
                    ["working", "On it"],
                    ["reviewing", "For review"],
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
              </div>
            ) : (
              <p className={`m-0 mt-0.5 ${mutedTextClass}`}>
                {link.direction === "sent"
                  ? `Waiting for ${link.peerName} to take it on.`
                  : "Take it on from the invitations in the app bar."}
              </p>
            )}
          </div>
        ))}
      </div>

      {/* Narrow, the two halves take turns; dragged wide, there is room for both at once. */}
      {split ? (
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-2">
          {conversation}
          {agent}
        </div>
      ) : (
        <>
          <div className="mb-2 flex items-center gap-1 rounded-lg border p-0.5">
            {(
              [
                ["talk", "Conversation"],
                ["agent", "Agent"],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                variant={showing === value ? "secondary" : "ghost"}
                className="flex-1"
                onClick={() => setShowing(value)}
              >
                {label}
              </Button>
            ))}
          </div>
          {showing === "talk" ? conversation : agent}
        </>
      )}
    </SidePanel>
  );
}
