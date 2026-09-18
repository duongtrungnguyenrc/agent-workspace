import { useEffect, useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import type { TicketDetail } from "../types/kanban";
import { ticketCode } from "../lib/format";
import { ticketCodeClass } from "../lib/styles";
import { Button } from "@/components/ui/button";
import { PlanStepper } from "./PlanStepper";
import { ProgressBar } from "./ProgressBar";

const STORAGE_KEY = "vibe-kanban:progress-collapsed";

function readCollapsed() {
  try { return window.localStorage.getItem(STORAGE_KEY) === "1"; } catch { return false; }
}

/**
 * Progress on the ticket an agent is working through. It follows the agent panel rather than sitting on top of it, and
 * it collapses to a single line, because a monitor that covers the conversation it is reporting on is worse than none.
 */
export function FloatingPlanStepper({
  ticket,
  gutter = 0,
  onOpen,
  onClose,
}: {
  ticket: TicketDetail | null;
  /** How much room the agent panel is taking on the right, so this never lands on top of it. */
  gutter?: number;
  onOpen: (id: number) => void;
  onClose: () => void;
}) {
  const [collapsed, setCollapsed] = useState(readCollapsed);

  useEffect(() => {
    try { window.localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0"); } catch { /* a private window forgets, which is fine */ }
  }, [collapsed]);

  if (!ticket?.plan_steps?.length) return null;
  const completed = ticket.plan_steps.filter((step) => step.status === "completed").length;
  const percent = Math.round((completed / ticket.plan_steps.length) * 100);

  return (
    <aside
      className="fixed bottom-4 z-40 w-[min(400px,calc(100vw-32px))] overflow-hidden rounded-xl border bg-card/95 text-card-foreground shadow-2xl shadow-black/15 backdrop-blur animate-in fade-in slide-in-from-bottom-4"
      style={{ right: gutter + 16, maxWidth: `calc(100vw - ${gutter + 32}px)` }}
      aria-live="polite"
    >
      <div className="flex items-start gap-1 p-2 pl-3">
        <button className="min-w-0 flex-1 text-left" type="button" onClick={() => onOpen(ticket.id)}>
          <span className={ticketCodeClass}>{ticketCode(ticket)}</span>
          <strong className="block truncate text-sm font-semibold">{ticket.title}</strong>
          <span className="text-xs text-muted-foreground">
            {completed}/{ticket.plan_steps.length} steps completed{collapsed ? ` · ${percent}%` : ""}
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={collapsed ? "Expand the progress monitor" : "Collapse the progress monitor"}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? <ChevronUpIcon /> : <ChevronDownIcon />}
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Close progress monitor" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      {collapsed ? (
        <div className="px-3 pb-3"><ProgressBar percent={percent} tone={percent === 100 ? "emerald" : "violet"} /></div>
      ) : (
        <>
          <div className="border-t px-3 pt-3"><ProgressBar percent={percent} tone={percent === 100 ? "emerald" : "violet"} /></div>
          <div className="max-h-64 overflow-y-auto p-3"><PlanStepper steps={ticket.plan_steps} compact /></div>
        </>
      )}
    </aside>
  );
}
