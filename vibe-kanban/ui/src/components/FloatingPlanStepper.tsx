import { useEffect, useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import type { TicketDetail } from "../types/kanban";
import { ticketCode } from "../lib/format";
import { ticketCodeClass } from "../lib/styles";
import { monitorProgressPercent } from "../lib/progress-monitors";
import { Button } from "@/components/ui/button";
import { PlanStepper } from "./PlanStepper";
import { ProgressBar } from "./ProgressBar";

const STORAGE_KEY = "vibe-kanban:progress-collapsed";

function readCollapsed() {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function Monitor({
  ticket,
  expanded,
  onToggle,
  onOpen,
  onClose,
}: {
  ticket: TicketDetail;
  expanded: boolean;
  onToggle: () => void;
  onOpen: (id: number) => void;
  onClose: (id: number) => void;
}) {
  const steps = ticket.plan_steps || [];
  const completed = steps.filter((step) => step.status === "completed").length;
  const percent = monitorProgressPercent(ticket);
  const tone = percent === 100 ? "emerald" : "violet";

  return (
    <section className="overflow-hidden rounded-xl border bg-card/95 text-card-foreground shadow-2xl shadow-black/15 backdrop-blur">
      <div className="flex items-start gap-1 p-2 pl-3">
        <button
          className="min-w-0 flex-1 text-left"
          type="button"
          onClick={() => onOpen(ticket.id)}
        >
          <span className={ticketCodeClass}>{ticketCode(ticket)}</span>
          <strong className="block truncate text-sm font-semibold">
            {ticket.title}
          </strong>
          <span className="text-xs text-muted-foreground">
            {completed}/{steps.length} steps completed
            {expanded ? "" : ` · ${percent}%`}
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={
            expanded
              ? `Collapse progress for ${ticketCode(ticket)}`
              : `Expand progress for ${ticketCode(ticket)}`
          }
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded ? <ChevronDownIcon /> : <ChevronUpIcon />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Stop watching ${ticketCode(ticket)}`}
          onClick={() => onClose(ticket.id)}
        >
          <XIcon />
        </Button>
      </div>
      {expanded ? (
        <>
          <div className="border-t px-3 pt-3">
            <ProgressBar percent={percent} tone={tone} />
          </div>
          <div className="max-h-64 overflow-y-auto p-3">
            <PlanStepper steps={steps} compact />
          </div>
        </>
      ) : (
        <div className="px-3 pb-3">
          <ProgressBar percent={percent} tone={tone} />
        </div>
      )}
    </section>
  );
}

/**
 * Progress on every ticket an agent is working through. It follows the agent panel rather than sitting on top of it,
 * because a monitor that covers the conversation it is reporting on is worse than none.
 *
 * Agents run in parallel, so this is a stack: the ticket that moved most recently is the one opened, and the others
 * stay as a line each with their bar. Opening one closes the rest, which keeps the stack the height of one monitor
 * plus a line per ticket however many are running.
 */
export function FloatingPlanStepper({
  tickets,
  gutter = 0,
  onOpen,
  onClose,
}: {
  tickets: TicketDetail[];
  /** How much room the agent panel is taking on the right, so this never lands on top of it. */
  gutter?: number;
  onOpen: (id: number) => void;
  onClose: (id: number) => void;
}) {
  // Which ticket is open. Null is the remembered "leave it collapsed", and the newest otherwise.
  const [opened, setOpened] = useState<number | null | undefined>(undefined);

  const newest = tickets[0]?.id ?? null;
  const expandedId =
    opened === undefined ? (readCollapsed() ? null : newest) : opened;

  useEffect(() => {
    if (opened === undefined) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, opened === null ? "1" : "0");
    } catch {
      /* a private window forgets, which is fine */
    }
  }, [opened]);

  if (!tickets.length) return null;

  return (
    <aside
      className="fixed bottom-4 z-40 grid max-h-[calc(100dvh-6rem)] w-[min(400px,calc(100vw-32px))] gap-2 overflow-y-auto animate-in fade-in slide-in-from-bottom-4"
      style={{ right: gutter + 16, maxWidth: `calc(100vw - ${gutter + 32}px)` }}
      aria-label="Progress"
      aria-live="polite"
    >
      {tickets.map((ticket) => (
        <Monitor
          key={ticket.id}
          ticket={ticket}
          expanded={expandedId === ticket.id}
          onToggle={() =>
            setOpened(expandedId === ticket.id ? null : ticket.id)
          }
          onOpen={onOpen}
          onClose={onClose}
        />
      ))}
    </aside>
  );
}
