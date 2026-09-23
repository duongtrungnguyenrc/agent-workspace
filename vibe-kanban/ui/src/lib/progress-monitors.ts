import type { TicketDetail } from "../types/kanban";

/**
 * The tickets the progress monitor is watching.
 *
 * Agents run in parallel, and the monitor held one ticket: the moment a second one logged a step, the first vanished
 * mid-run and whoever was watching it lost the thread. It keeps a list now, most recently active first, so two agents
 * working at once are two rows rather than a fight over one.
 */

/** Enough to see what is running without the stack owning the screen; the oldest drops off rather than piling up. */
export const MONITOR_LIMIT = 4;

/** A ticket with no checklist has no progress to report, so it is not something to watch. */
export function worthMonitoring(ticket: TicketDetail | null | undefined) {
  return Boolean(ticket?.plan_steps?.length);
}

export function monitorProgress(
  current: TicketDetail[],
  ticket: TicketDetail,
  limit = MONITOR_LIMIT,
) {
  if (!worthMonitoring(ticket))
    return current.filter((item) => item.id !== ticket.id);
  // The one that just moved goes to the front, whether it was already being watched or not.
  return [ticket, ...current.filter((item) => item.id !== ticket.id)].slice(
    0,
    Math.max(1, limit),
  );
}

export function stopMonitoring(current: TicketDetail[], id: number) {
  return current.filter((item) => item.id !== id);
}

/** Refreshes one that is already being watched, and never adds one that is not. */
export function refreshMonitored(
  current: TicketDetail[],
  ticket: TicketDetail,
) {
  if (!current.some((item) => item.id === ticket.id)) return current;
  if (!worthMonitoring(ticket)) return stopMonitoring(current, ticket.id);
  return current.map((item) => (item.id === ticket.id ? ticket : item));
}

export function monitorProgressPercent(ticket: TicketDetail) {
  const steps = ticket.plan_steps || [];
  if (!steps.length) return 0;
  const completed = steps.filter((step) => step.status === "completed").length;
  return Math.round((completed / steps.length) * 100);
}
