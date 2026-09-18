import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronsUpDownIcon,
  MessageSquarePlusIcon,
  SearchIcon,
  TicketIcon,
} from "lucide-react";
import { formatDate } from "../lib/format";
import type { GatewayConversation } from "../types/gateway";
import { Badge } from "./Badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Props = {
  conversations: GatewayConversation[];
  current: string;
  title: string;
  waiting?: Set<string>;
  /** Which edge the list hangs from, so a picker on the right does not open off the panel. */
  align?: "start" | "end";
  compact?: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
};

/** Past work is worth returning to, so the conversation list is in the header rather than behind session settings. */
export function ConversationPicker({
  conversations,
  current,
  title,
  waiting,
  align = "start",
  compact = false,
  onSelect,
  onCreate,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!panel.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = conversations.filter(
      (item) =>
        !needle ||
        item.title.toLowerCase().includes(needle) ||
        (item.ticketId ? `vk-${item.ticketId}`.includes(needle) : false),
    );
    const byTicket = new Map<string, GatewayConversation[]>();
    for (const item of matched) {
      const key = item.ticketId ? `VK-${item.ticketId}` : "Standalone";
      byTicket.set(key, [...(byTicket.get(key) || []), item]);
    }
    return [...byTicket.entries()]
      .sort((a, b) =>
        a[0] === "Standalone"
          ? 1
          : b[0] === "Standalone"
            ? -1
            : a[0].localeCompare(b[0], undefined, { numeric: true }),
      )
      .map(
        ([label, items]) =>
          [
            label,
            [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
          ] as const,
      );
  }, [conversations, query]);

  return (
    <div className="relative" ref={panel}>
      <button
        type="button"
        aria-label="Choose a conversation"
        className={cn(
          "flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left hover:bg-accent/60",
          compact && "border px-2 py-1",
        )}
        onClick={() => setOpen((value) => !value)}
      >
        <span
          className={cn(
            "truncate",
            compact
              ? "max-w-40 text-xs text-muted-foreground"
              : "text-base font-semibold tracking-tight",
          )}
        >
          {title}
        </span>
        <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </button>

      {open ? (
        <div
          className={cn(
            "absolute top-full z-30 mt-1 w-[min(26rem,calc(100vw-3rem))] overflow-hidden rounded-lg border bg-popover shadow-md",
            align === "end" ? "right-0" : "left-0",
          )}
        >
          <div className="flex items-center gap-2 border-b px-2 py-1.5">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <Input
              autoFocus
              value={query}
              placeholder="Search conversations"
              className="h-7 border-0 px-0 shadow-none focus-visible:ring-0"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="max-h-72 overflow-y-auto p-1">
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent/60"
              onClick={() => {
                setOpen(false);
                setQuery("");
                onCreate();
              }}
            >
              <MessageSquarePlusIcon className="size-3.5" /> New conversation
            </button>
            {groups.map(([label, items]) => (
              <div key={label}>
                <p className="m-0 flex items-center gap-1 px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
                  {label === "Standalone" ? null : (
                    <TicketIcon className="size-3" />
                  )}
                  {label}
                </p>
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={cn(
                      "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent/60",
                      item.id === current && "bg-accent text-accent-foreground",
                    )}
                    onClick={() => {
                      setOpen(false);
                      setQuery("");
                      onSelect(item.id);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {item.title}
                    </span>
                    {waiting?.has(item.id) ? (
                      <Badge tone="amber">waiting</Badge>
                    ) : null}
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {formatDate(item.updatedAt)}
                    </span>
                  </button>
                ))}
              </div>
            ))}
            {groups.length ? null : (
              <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                Nothing matches.
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
