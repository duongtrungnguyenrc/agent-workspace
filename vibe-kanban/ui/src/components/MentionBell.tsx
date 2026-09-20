import { useCallback, useEffect, useState } from "react";
import { BellIcon, CheckIcon, HandIcon, AtSignIcon } from "lucide-react";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { acquireSocket } from "../lib/socket";
import type { WorkspaceMention } from "../types/workspace";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * What is waiting on you: someone wrote your name, or handed you a ticket. The server sends these to your sockets
 * only, so a workspace of one never sees this button at all.
 */
export function MentionBell({
  enabled,
  onOpenTicket,
}: {
  enabled: boolean;
  onOpenTicket: (ticketId: number) => void;
}) {
  const [mentions, setMentions] = useState<WorkspaceMention[]>([]);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      setMentions(await api.mentions());
    } catch {
      /* Nothing waiting is the same as not being able to ask. */
    }
  }, [enabled]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!enabled) return;
    const handle = acquireSocket();
    const onMention = (mention: WorkspaceMention) =>
      setMentions((current) =>
        current.some((item) => item.id === mention.id)
          ? current
          : [mention, ...current],
      );
    handle.socket.on("mention:new", onMention);
    return () => {
      handle.socket.off("mention:new", onMention);
      handle.release();
    };
  }, [enabled]);

  const unread = mentions.filter((mention) => !mention.readAt).length;
  if (!enabled || !mentions.length) return null;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Opening the list is reading it; clearing it is a separate, deliberate act.
        if (next && unread)
          api
            .readMentions()
            .then(load)
            .catch(() => undefined);
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={
            unread ? `${unread} things waiting on you` : "Things waiting on you"
          }
        >
          <BellIcon />
          {unread ? (
            <span className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-primary text-[9px] font-semibold text-primary-foreground tabular-nums">
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 p-0">
        <div className="border-b px-3 py-2 text-xs font-semibold">
          Waiting on you · {mentions.length}
        </div>
        <ul className="m-0 max-h-80 list-none overflow-y-auto p-0">
          {mentions.map((mention) => (
            <li className="border-b last:border-b-0" key={mention.id}>
              <div className="flex items-start gap-2 px-3 py-2">
                <button
                  className="min-w-0 flex-1 text-left"
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    if (mention.subjectType === "ticket")
                      onOpenTicket(Number(mention.subjectId));
                  }}
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    {mention.kind === "handoff" ? (
                      <HandIcon className="size-3.5 text-primary" />
                    ) : (
                      <AtSignIcon className="size-3.5 text-primary" />
                    )}
                    {mention.kind === "handoff"
                      ? `${mention.createdBy} handed you #${mention.subjectId}`
                      : `${mention.createdBy} mentioned you on #${mention.subjectId}`}
                  </span>
                  {mention.text ? (
                    <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                      {mention.text}
                    </span>
                  ) : null}
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">
                    {formatDate(mention.createdAt)}
                  </span>
                </button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Clear this"
                  onClick={async () => {
                    try {
                      await api.resolveMention(mention.id);
                      setMentions((current) =>
                        current.filter((item) => item.id !== mention.id),
                      );
                    } catch {
                      /* Leaving it in the list is the safe failure. */
                    }
                  }}
                >
                  <CheckIcon />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
