import { memo, useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangleIcon,
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  CircleDotIcon,
  FilePenLineIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  TerminalIcon,
  UserIcon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react";
import { Markdown } from "../lib/markdown";
import { sameTranscriptItem, type TranscriptItem } from "./agent-console-model";
import { Badge } from "./Badge";
import { DiffView } from "./DiffView";
import { cn } from "@/lib/utils";

const TOOL_TONE: Record<string, string> = {
  running: "sky",
  completed: "emerald",
  failed: "rose",
};
// Written out rather than composed, because Tailwind only emits classes it can see in the source.
const ICON_COLOR: Record<string, string> = {
  sky: "text-sky-600 dark:text-sky-400",
  emerald: "text-emerald-600 dark:text-emerald-400",
  rose: "text-rose-600 dark:text-rose-400",
  amber: "text-amber-600 dark:text-amber-400",
  violet: "text-violet-600 dark:text-violet-400",
  teal: "text-teal-600 dark:text-teal-400",
  slate: "text-muted-foreground",
};

function Step({
  icon,
  tone,
  title,
  detail,
  children,
  open: initiallyOpen = false,
}: {
  icon: React.ReactNode;
  tone: string;
  title: React.ReactNode;
  detail?: string;
  children?: React.ReactNode;
  open?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const expandable = Boolean(children || (detail && detail.length > 120));
  return (
    <div className="rounded-lg border bg-muted/30 text-sm">
      <button
        className={cn(
          "flex w-full items-center gap-2 px-3 py-2 text-left",
          expandable ? "cursor-pointer" : "cursor-default",
        )}
        type="button"
        disabled={!expandable}
        onClick={() => setOpen((value) => !value)}
      >
        <span
          className={cn(
            "shrink-0",
            ICON_COLOR[tone] || "text-muted-foreground",
          )}
        >
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {detail && !open ? (
          <span className="hidden min-w-0 max-w-[45%] truncate font-mono text-[11px] text-muted-foreground sm:block">
            {detail}
          </span>
        ) : null}
        {expandable ? (
          <ChevronRightIcon
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
        ) : null}
      </button>
      {open ? (
        <div className="border-t px-3 py-2">
          {children || (
            <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5">
              {detail}
            </pre>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Renders a run the way an editor extension does: your turn, the answer as it is written, and each tool call as one
 * line that settles into its result. Terminal output and routing notices stay collapsed so the conversation reads.
 */
export function AgentTranscript({
  items,
  empty,
}: {
  items: TranscriptItem[];
  empty: React.ReactNode;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const pinned = useRef(true);
  // Only the tail moves while an answer streams, so that is all the scroller needs to watch.
  const last = items[items.length - 1];
  const tail = last
    ? `${last.id}:${"text" in last ? last.text.length : "status" in last ? last.status : ""}`
    : "";

  // Rows differ wildly in height, from one line to a whole diff, so each one is measured as it mounts.
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 84,
    getItemKey: (index) => items[index].id,
    overscan: 8,
    paddingStart: 20,
    paddingEnd: 20,
  });

  useEffect(() => {
    if (!pinned.current || !items.length) return;
    virtualizer.scrollToIndex(items.length - 1, { align: "end" });
  }, [items.length, tail, virtualizer]);

  if (!items.length) {
    return (
      <div className="flex-1 overflow-y-auto px-4 py-5" ref={scroller}>
        {empty}
      </div>
    );
  }

  const rows = virtualizer.getVirtualItems();

  return (
    <div
      className="flex-1 overflow-y-auto px-4"
      ref={scroller}
      aria-live="polite"
      onScroll={(event) => {
        const element = event.currentTarget;
        pinned.current =
          element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      }}
    >
      <div
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {rows.map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 left-0 w-full pb-4"
            style={{ transform: `translateY(${row.start}px)` }}
          >
            <TranscriptRow item={items[row.index]} />
          </div>
        ))}
      </div>
    </div>
  );
}

const TranscriptRow = memo(
  function TranscriptRow({ item }: { item: TranscriptItem }) {
    return (
      <>
        {((): React.ReactNode => {
          if (item.kind === "user") {
            return (
              <div className="flex justify-end gap-2" key={item.id}>
                <div className="max-w-[min(42rem,85%)] rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm leading-6 whitespace-pre-wrap break-words text-primary-foreground">
                  {item.text}
                </div>
                <span className="mt-1 grid size-6 shrink-0 place-items-center rounded-full bg-muted">
                  <UserIcon className="size-3.5" />
                </span>
              </div>
            );
          }
          if (item.kind === "assistant") {
            return (
              <div className="flex gap-2" key={item.id}>
                <span className="mt-1 grid size-6 shrink-0 place-items-center rounded-full bg-violet-500/10 text-violet-600 dark:text-violet-400">
                  <BotIcon className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <Markdown value={item.text} />
                  {item.streaming ? (
                    <span
                      className="mt-1 inline-block h-4 w-2 animate-pulse rounded-sm bg-primary align-middle"
                      aria-label="still writing"
                    />
                  ) : null}
                </div>
              </div>
            );
          }
          if (item.kind === "cowork") {
            return (
              <div className="flex gap-2" key={item.id}>
                <span
                  className={`mt-1 grid size-6 shrink-0 place-items-center rounded-full ${
                    item.mine
                      ? "bg-muted text-muted-foreground"
                      : "bg-sky-500/10 text-sky-600 dark:text-sky-400"
                  }`}
                >
                  {item.messageKind === "agent" ? (
                    <BotIcon className="size-3.5" />
                  ) : (
                    <UsersIcon className="size-3.5" />
                  )}
                </span>
                <div
                  className={`min-w-0 flex-1 rounded-2xl rounded-tl-sm border px-3.5 py-2 ${
                    item.mine ? "" : "border-sky-500/30 bg-sky-500/5"
                  }`}
                >
                  <span className="block text-[11px] font-semibold">
                    {item.mine ? "you, to" : "from"} {item.workspace}
                    {item.author ? ` · ${item.author}` : ""}
                    {item.messageKind !== "note" ? ` · ${item.messageKind}` : ""}
                  </span>
                  <span className="mt-0.5 block text-sm leading-6 whitespace-pre-wrap">
                    {item.body}
                  </span>
                </div>
              </div>
            );
          }
          if (item.kind === "tool") {
            const running = item.status === "running";
            return (
              <Step
                key={item.id}
                tone={TOOL_TONE[item.status] || "sky"}
                icon={
                  running ? (
                    <LoaderCircleIcon className="size-3.5 animate-spin" />
                  ) : item.status === "failed" ? (
                    <AlertTriangleIcon className="size-3.5" />
                  ) : (
                    <CheckIcon className="size-3.5" />
                  )
                }
                title={
                  <span className="flex items-center gap-2">
                    <span className="font-medium">{item.name}</span>
                    <Badge tone={TOOL_TONE[item.status] || "neutral"}>
                      {item.status}
                    </Badge>
                  </span>
                }
                detail={item.summary}
              >
                {item.patch || item.detail ? (
                  <div className="grid gap-2">
                    {item.summary && item.summary.length > 120 ? (
                      <pre className="m-0 max-h-60 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px] leading-5 whitespace-pre-wrap break-words">
                        {item.summary}
                      </pre>
                    ) : null}
                    {item.patch ? <DiffView diff={item.patch} /> : null}
                    {item.detail ? (
                      <pre className="m-0 max-h-72 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px] leading-5 whitespace-pre-wrap break-words">
                        {item.detail}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
              </Step>
            );
          }
          if (item.kind === "files") {
            return (
              <Step
                key={item.id}
                tone="amber"
                icon={<FilePenLineIcon className="size-3.5" />}
                title={`${item.paths.length} file${item.paths.length === 1 ? "" : "s"} changed`}
              >
                <div className="grid gap-1">
                  {item.paths.map((path) => (
                    <code className="break-all text-xs" key={path}>
                      {path}
                    </code>
                  ))}
                </div>
              </Step>
            );
          }
          if (item.kind === "output") {
            return (
              <Step
                key={item.id}
                tone="slate"
                icon={<TerminalIcon className="size-3.5" />}
                title={item.channel}
                detail={item.text}
              />
            );
          }
          if (item.kind === "reasoning") {
            return (
              <Step
                key={item.id}
                tone="violet"
                icon={
                  item.streaming ? (
                    <LoaderCircleIcon className="size-3.5 animate-spin" />
                  ) : (
                    <BrainIcon className="size-3.5" />
                  )
                }
                title={
                  <span className="text-muted-foreground">
                    {item.streaming ? "Thinking…" : "Thought for a moment"}
                  </span>
                }
              >
                <p className="m-0 whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground italic">
                  {item.text}
                </p>
              </Step>
            );
          }
          if (item.kind === "plan") {
            const done = item.steps.filter(
              (step) => step.status === "completed",
            ).length;
            return (
              <Step
                key={item.id}
                tone="teal"
                icon={<ListChecksIcon className="size-3.5" />}
                title={
                  <span className="flex items-center gap-2">
                    <span className="font-medium">Plan</span>
                    <Badge tone="neutral">
                      {done}/{item.steps.length}
                    </Badge>
                  </span>
                }
                open
              >
                <ol className="m-0 grid list-none gap-1 p-0">
                  {item.steps.map((step, index) => (
                    <li
                      key={`${step.text}-${index}`}
                      className="flex items-start gap-2 text-xs"
                    >
                      {step.status === "completed" ? (
                        <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : step.status === "in_progress" ||
                        step.status === "running" ? (
                        <CircleDotIcon className="mt-0.5 size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                      ) : (
                        <CircleDashedIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <span
                        className={cn(
                          "min-w-0 break-words",
                          step.status === "completed" &&
                            "text-muted-foreground line-through",
                        )}
                      >
                        {step.text}
                      </span>
                    </li>
                  ))}
                </ol>
              </Step>
            );
          }
          if (item.kind === "error") {
            return (
              <div
                className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
                key={item.id}
              >
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
                <div className="min-w-0">
                  <p className="m-0 font-medium text-destructive">
                    {item.message}
                  </p>
                  {item.code ? (
                    <span className="text-xs text-muted-foreground">
                      {item.code}
                    </span>
                  ) : null}
                </div>
              </div>
            );
          }
          return (
            <p
              className="m-0 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground"
              key={item.id}
            >
              <Badge tone="neutral">{item.label}</Badge>
              {item.text ? (
                <span className="min-w-0 truncate">{item.text}</span>
              ) : null}
            </p>
          );
        })()}
      </>
    );
  },
  (previous, next) => sameTranscriptItem(previous.item, next.item),
);
