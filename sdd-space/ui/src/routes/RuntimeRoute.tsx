import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ActivityIcon, ArrowUpRightIcon, ChevronRightIcon, PauseIcon, PlayIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useRuntimeLogs } from "@/hooks/useRuntimeLogs";
import { bufferSize, logWindow, rowHeight, type RuntimeLog } from "@/lib/runtime-logs";
import { cn } from "@/lib/utils";

const tones = {
  injected: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  ok: "bg-muted text-muted-foreground",
  allowed: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  blocked: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
  denied: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
  error: "bg-red-500/10 text-red-700 dark:text-red-300",
};
const grid =
  "grid grid-cols-[minmax(0,1fr)_5rem_1rem] items-center gap-2 px-3 sm:px-4 md:grid-cols-[7rem_6rem_minmax(0,1fr)_6rem_5rem_4rem_1rem]";
function clock(value: string) {
  const date = new Date(value);
  return date.toTimeString().slice(0, 8) + "." + String(date.getMilliseconds()).padStart(3, "0");
}
function badge(row: RuntimeLog) {
  return (
    <span
      className={cn("rounded-md px-2 py-0.5 text-xs font-medium capitalize justify-self-start", tones[row.outcome])}
    >
      {row.outcome}
    </span>
  );
}

export default function RuntimeRoute() {
  const viewport = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(480);
  const [top, setTop] = useState(0);
  const [paused, setPaused] = useState(false);
  const [selected, setSelected] = useState<RuntimeLog | null>(null);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [outcome, setOutcome] = useState("");
  const { rows, status, gap } = useRuntimeLogs(paused || !!selected);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (!source || row.source === source) &&
        (!outcome || row.outcome === outcome) &&
        (!term ||
          [row.event, row.action, row.reason, row.ticket_id && "SDD-" + row.ticket_id]
            .join(" ")
            .toLowerCase()
            .includes(term)),
    );
  }, [query, source, outcome, rows]);
  function resetScroll() {
    viewport.current?.scrollTo(0, 0);
    setTop(0);
  }
  const [first, end] = logWindow(filtered.length, top, height);
  return (
    <section className="flex h-[calc(100dvh-var(--app-bar-height)-2.5rem)] min-h-[32rem] min-w-0 flex-col gap-4">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
            <ActivityIcon className="size-5 text-primary" />
            Runtime logs
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs font-medium tracking-normal"
            >
              <span className={cn("size-1.5 rounded-full", status === "Live" ? "bg-emerald-500" : "bg-amber-500")} />
              {status}
            </span>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Agent hooks and ticket tools</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (paused) resetScroll();
            setPaused(!paused);
          }}
        >
          {paused ? (
            <>
              <PlayIcon />
              Resume
            </>
          ) : (
            <>
              <PauseIcon />
              Pause
            </>
          )}
        </Button>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
        <div className="flex flex-wrap items-center gap-2 p-3">
          <div className="relative w-full md:max-w-sm">
            <SearchIcon className="absolute left-3 top-3 size-3.5 text-muted-foreground" />
            <Input
              type="search"
              aria-label="Search logs"
              placeholder="Search ticket, event, action or reason"
              className="pl-9"
              value={query}
              onChange={(e) => {
                resetScroll();
                setQuery(e.target.value);
              }}
            />
          </div>
          <select
            aria-label="Source"
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={source}
            onChange={(e) => {
              resetScroll();
              setSource(e.target.value);
            }}
          >
            <option value="">All sources</option>
            {["antigravity", "claude-code", "codex", "copilot", "mcp"].map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <select
            aria-label="Outcome"
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={outcome}
            onChange={(e) => {
              resetScroll();
              setOutcome(e.target.value);
            }}
          >
            <option value="">All outcomes</option>
            {Object.keys(tones).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <span className="ml-auto text-xs tabular-nums text-muted-foreground">
            {filtered.length.toLocaleString()} of {rows.length.toLocaleString()}
          </span>
        </div>
        {gap && (
          <p role="status" className="bg-amber-500/10 p-2 text-sm">
            A batch exceeded {bufferSize.toLocaleString()} events. Only the newest entries are shown.
          </p>
        )}
        <div className={cn(grid, "border-y bg-muted/50 py-2 text-xs font-medium text-muted-foreground")}>
          <span className="hidden md:block">Local time</span>
          <span className="hidden md:block">Source</span>
          <span>Event / action</span>
          <span className="hidden md:block">Ticket</span>
          <span>Outcome</span>
          <span className="hidden text-right md:block">Duration</span>
        </div>
        <div
          ref={viewport}
          role="list"
          aria-label="Runtime events"
          tabIndex={0}
          className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
          onScroll={(e) => {
            const y = e.currentTarget.scrollTop;
            setTop(y);
            if (y > 0) setPaused(true);
          }}
        >
          {filtered.length === 0 ? (
            <div className="grid h-full place-content-center gap-1 p-4 text-center text-sm">
              <strong>
                {rows.length ? "No matching events" : status === "Live" ? "Waiting for runtime events" : status}
              </strong>
              <span className="text-muted-foreground">
                {rows.length
                  ? "Adjust the filters to see more events."
                  : "Run an agent hook or a ticket tool in this workspace."}
              </span>
            </div>
          ) : (
            <div style={{ height: filtered.length * rowHeight }}>
              {filtered.slice(first, end).map((row, index) => (
                <div
                  key={row.id}
                  role="listitem"
                  aria-setsize={filtered.length}
                  aria-posinset={first + index + 1}
                  className="absolute inset-x-0 top-0"
                  style={{ height: rowHeight, transform: `translateY(${(first + index) * rowHeight}px)` }}
                >
                  <button
                    type="button"
                    onClick={() => setSelected(row)}
                    className={cn(
                      grid,
                      "h-full w-full border-b border-border/60 text-left text-xs hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                    )}
                  >
                    <time className="hidden font-mono text-muted-foreground md:block">{clock(row.created_at)}</time>
                    <span className="hidden font-medium md:block">{row.source}</span>
                    <span className="min-w-0">
                      <span className="block truncate font-mono font-medium">
                        {row.event}
                        {row.action && <span className="text-muted-foreground"> / {row.action}</span>}
                        {row.reason && <span className="text-muted-foreground"> · {row.reason}</span>}
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground md:hidden">
                        {clock(row.created_at)} · {row.source} {row.ticket_id && "· SDD-" + row.ticket_id}
                      </span>
                    </span>
                    <span className="hidden text-muted-foreground md:block">
                      {row.ticket_id ? "SDD-" + row.ticket_id : "—"}
                    </span>
                    {badge(row)}
                    <span className="hidden text-right font-mono text-muted-foreground md:block">
                      {row.duration_ms} ms
                    </span>
                    <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        <footer className="border-t px-4 py-2 text-xs text-muted-foreground">
          Latest {bufferSize.toLocaleString()} events · Scrolling pauses live updates
        </footer>
      </div>
      <Sheet
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <SheetContent className="overflow-y-auto" aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Runtime event #{selected?.id}</SheetTitle>
          </SheetHeader>
          {selected && (
            <div className="grid gap-4 px-5 pb-6 text-sm">
              {badge(selected)}
              <h2 className="break-all font-mono text-base font-semibold">{selected.event}</h2>
              <dl className="grid gap-3">
                {[
                  ["Source", selected.source],
                  ["Action", selected.action],
                  ["Reason", selected.reason],
                  ["Recorded", selected.created_at],
                  ["Duration", selected.duration_ms + " ms"],
                ].map(
                  ([label, value]) =>
                    value && (
                      <div key={label} className="grid gap-1 border-t pt-3">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="break-words font-mono text-xs">{value}</dd>
                      </div>
                    ),
                )}
              </dl>
              {selected.ticket_id && (
                <Link
                  className="flex items-center gap-1 text-primary underline"
                  to="/tickets/$ticketId"
                  params={{ ticketId: String(selected.ticket_id) }}
                >
                  Open SDD-{selected.ticket_id}
                  <ArrowUpRightIcon className="size-4" />
                </Link>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
    </section>
  );
}
